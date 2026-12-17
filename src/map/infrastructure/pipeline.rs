//! Image builds declared by GitLab CI and GitHub Actions. They tell which
//! Dockerfile produces an image that a manifest only mentions by name. The
//! map receives the file, line and job name, never a command or a value.
use super::{
    images, paths,
    shell::{self, Action, Vars},
    yaml::{self, Node},
};
use crate::map::config;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

const FILES: usize = 64;
const BYTES: u64 = 256 * 1024;
const SCRIPT: usize = 32 * 1024;
const JOBS: usize = 512;
const COMBINATIONS: usize = 64;
const DEPTH: u8 = 12;

pub(super) struct Build {
    pub file: String,
    pub line: usize,
    pub job: String,
    pub dockerfile: String,
    pub context: String,
    pub images: Vec<String>,
}

/// Hidden files are not part of the project inventory, so the few fixed
/// locations are read on their own and only for this purpose.
pub(super) fn load(root: &Path) -> Vec<Build> {
    let mut found = Found::default();
    gitlab(root, &mut found);
    github(root, &mut found);
    found.finish()
}

fn read(root: &Path, file: &str) -> Option<Vec<Node>> {
    if !config::safe_path(file) {
        return None;
    }
    let path = config::local_file(root, paths::parent(file), file.rsplit('/').next()?).ok()??;
    let text = String::from_utf8(config::bounded(&path, BYTES).ok()?).ok()?;
    Some(yaml::documents(&text, SCRIPT))
}

#[derive(Default)]
struct Found {
    builds: Vec<Build>,
    tags: BTreeSet<(String, String)>,
}

impl Found {
    fn script(&mut self, at: (&str, usize, &str), script: &str, vars: &mut Vars, dir: &str) {
        for action in shell::actions(script, vars, dir) {
            match action {
                Action::Tag { from, to } => {
                    if self.tags.len() < 1024 {
                        self.tags.insert((from, to));
                    }
                }
                Action::Build {
                    dockerfile,
                    context,
                    images,
                } => self.build(at, dockerfile, context, images),
            }
        }
    }

    fn build(
        &mut self,
        (file, line, job): (&str, usize, &str),
        dockerfile: String,
        context: String,
        images: Vec<String>,
    ) {
        let label = job.len() <= 80
            && job
                .chars()
                .all(|c| c.is_alphanumeric() || " ._-:/".contains(c));
        if self.builds.len() < 1024 {
            self.builds.push(Build {
                file: file.into(),
                line,
                job: if label { job.into() } else { String::new() },
                dockerfile,
                context,
                images,
            });
        }
    }

    // A release job can push the same image under another name.
    fn finish(mut self) -> Vec<Build> {
        for build in &mut self.builds {
            let mut next = 0;
            while let Some(name) = build.images.get(next).cloned() {
                for (from, to) in &self.tags {
                    if *from == name && !build.images.contains(to) && build.images.len() < 16 {
                        build.images.push(to.clone());
                    }
                }
                next += 1;
            }
            build.images.sort();
            build.images.dedup();
        }
        self.builds
    }
}

type Anchors<'a> = BTreeMap<usize, &'a Node>;

fn anchors<'a>(node: &'a Node, found: &mut Anchors<'a>) {
    if node.anchor != 0 {
        found.insert(node.anchor, node);
    }
    for child in node.fields.values().chain(&node.list) {
        anchors(child, found);
    }
}

/// A node with the anchors of its own document.
#[derive(Clone, Copy)]
struct At<'a> {
    node: &'a Node,
    anchors: &'a Anchors<'a>,
    file: &'a str,
}

impl<'a> At<'a> {
    fn with(self, node: &'a Node) -> Self {
        let node = self.anchors.get(&node.alias).copied().unwrap_or(node);
        Self { node, ..self }
    }

    fn merged(self) -> impl DoubleEndedIterator<Item = Self> {
        let merge = self.node.fields.get("<<");
        let many = merge.into_iter().flat_map(|node| node.list.iter());
        let one = merge.filter(|node| node.list.is_empty());
        one.into_iter().chain(many).map(move |node| self.with(node))
    }

    fn field(self, key: &str, depth: u8) -> Option<Self> {
        if let Some(node) = self.node.fields.get(key) {
            return Some(self.with(node));
        }
        if depth == 0 {
            return None;
        }
        self.merged().find_map(|m| m.field(key, depth - 1))
    }

    fn variables(self, vars: &mut Vars, depth: u8) {
        if depth > 0 {
            for part in self.merged().rev() {
                part.variables(vars, depth - 1);
            }
        }
        for (name, node) in &self.node.fields {
            let node = self.with(node).node;
            let value = node.at("value").unwrap_or(node);
            if value.fields.is_empty() && value.list.is_empty() {
                vars.set(name, &value.text);
            }
        }
    }
}

struct Source<'a> {
    file: &'a str,
    root: &'a Node,
    anchors: Anchors<'a>,
}

/// Later files override earlier ones, and the main file comes last.
struct Gitlab<'a> {
    sources: &'a [Source<'a>],
}

impl<'a> Gitlab<'a> {
    fn all(&self, name: &str) -> impl DoubleEndedIterator<Item = At<'a>> {
        self.sources.iter().filter_map(move |source| {
            let at = At {
                node: source.root,
                anchors: &source.anchors,
                file: source.file,
            };
            Some(at.with(source.root.fields.get(name)?))
        })
    }

    fn parents(job: At<'a>) -> Vec<&'a str> {
        let Some(at) = job.field("extends", DEPTH) else {
            return Vec::new();
        };
        std::iter::once(at.node)
            .chain(&at.node.list)
            .map(|n| n.text.as_str())
            .filter(|s| !s.is_empty())
            .take(16)
            .collect()
    }

    fn lookup(&self, name: &str, key: &str, depth: u8) -> Option<At<'a>> {
        self.all(name)
            .rev()
            .find_map(|job| job.field(key, DEPTH))
            .or_else(|| {
                (depth > 0).then_some(())?;
                self.all(name)
                    .rev()
                    .flat_map(Self::parents)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .find_map(|parent| self.lookup(parent, key, depth - 1))
            })
    }

    fn variables(&self, name: &str, vars: &mut Vars, depth: u8) {
        for job in self.all(name) {
            if depth > 0 {
                for parent in Self::parents(job) {
                    self.variables(parent, vars, depth - 1);
                }
            }
            if let Some(own) = job.field("variables", DEPTH) {
                own.variables(vars, DEPTH);
            }
        }
    }

    fn script(&self, at: At<'a>, out: &mut String, depth: u8) {
        if depth == 0 || out.len() > SCRIPT {
            return;
        }
        // `!reference [.job, script]` arrives as a plain two-item list.
        if let [job, key] = at.node.list.as_slice()
            && job.text.starts_with('.')
            && let Some(found) = self.lookup(&job.text, &key.text, DEPTH)
        {
            return self.script(found, out, depth - 1);
        }
        out.push_str(&at.node.text);
        out.push('\n');
        for line in &at.node.list {
            self.script(at.with(line), out, depth - 1);
        }
    }
}

fn gitlab(root: &Path, found: &mut Found) {
    let mut queue = vec![".gitlab-ci.yml".to_owned()];
    let mut loaded: Vec<(String, Node)> = Vec::new();
    while let Some(file) = queue.pop() {
        if loaded.len() >= FILES || loaded.iter().any(|(name, _)| *name == file) {
            continue;
        }
        for doc in read(root, &file).unwrap_or_default() {
            if let Some(include) = doc.at("include") {
                for item in std::iter::once(include).chain(&include.list) {
                    for path in [&item.text, item.get("local")] {
                        if !path.is_empty() && !path.contains("://") {
                            queue.extend(paths::join("", path.trim_start_matches('/')));
                        }
                    }
                }
            }
            loaded.push((file.clone(), doc));
        }
    }
    loaded.reverse();
    let sources: Vec<_> = loaded
        .iter()
        .map(|(file, root)| {
            let mut found = Anchors::new();
            anchors(root, &mut found);
            Source {
                file,
                root,
                anchors: found,
            }
        })
        .collect();
    let ci = Gitlab { sources: &sources };
    let mut shared = Vars::default();
    for at in ci.all("variables") {
        at.variables(&mut shared, DEPTH);
    }
    let names: BTreeSet<_> = loaded.iter().flat_map(|(_, doc)| doc.fields.keys()).collect();
    for name in names.into_iter().take(JOBS) {
        if name.starts_with('.')
            || matches!(
                name.as_str(),
                "default" | "include" | "stages" | "variables" | "workflow" | "spec" | "cache"
                    | "image" | "services" | "before_script" | "after_script"
            )
        {
            continue;
        }
        let Some(script) = ci.lookup(name, "script", DEPTH) else {
            continue;
        };
        let Some(job) = ci.all(name).next_back() else {
            continue;
        };
        let mut text = String::new();
        if let Some(before) = ci
            .lookup(name, "before_script", DEPTH)
            .or_else(|| ci.lookup("default", "before_script", 0))
            .or_else(|| ci.all("before_script").next_back())
        {
            ci.script(before, &mut text, DEPTH);
        }
        ci.script(script, &mut text, DEPTH);
        let mut vars = shared.clone();
        ci.variables(name, &mut vars, DEPTH);
        vars.set("CI_PROJECT_DIR", paths::ROOT);
        let matrix = ci
            .lookup(name, "parallel", DEPTH)
            .and_then(|p| p.field("matrix", DEPTH));
        for choice in choices(matrix.iter().flat_map(|m| &m.node.list)) {
            let mut vars = vars.clone();
            for (key, value) in &choice {
                vars.set(key, value);
            }
            found.script((job.file, job.node.line, name), &text, &mut vars, "");
        }
    }
}

type Choice = BTreeMap<String, String>;

/// Every combination of the lists in each group, or a single empty one.
fn choices<'a>(groups: impl Iterator<Item = &'a Node>) -> Vec<Choice> {
    let mut found = Vec::new();
    for group in groups {
        let mut part = vec![Choice::new()];
        for (key, values) in &group.fields {
            if values.list.is_empty() {
                part.iter_mut().for_each(|c| flat(key, values, c));
                continue;
            }
            part = part
                .iter()
                .flat_map(|base| {
                    values.list.iter().map(move |value| {
                        let mut next = base.clone();
                        flat(key, value, &mut next);
                        next
                    })
                })
                .take(COMBINATIONS)
                .collect();
        }
        found.extend(part);
        found.truncate(COMBINATIONS);
    }
    if found.is_empty() {
        found.push(Choice::new());
    }
    found
}

fn flat(key: &str, value: &Node, out: &mut Choice) {
    for (name, child) in &value.fields {
        flat(&format!("{key}.{name}"), child, out);
    }
    if value.fields.is_empty() && value.list.is_empty() {
        out.insert(key.into(), value.text.clone());
    }
}

fn github(root: &Path, found: &mut Found) {
    const DIR: &str = ".github/workflows";
    // Checked before listing: the folder could be a link out of the project.
    if !config::inside(root, DIR) {
        return;
    }
    let Ok(entries) = fs::read_dir(root.join(DIR)) else {
        return;
    };
    let files: BTreeSet<_> = entries
        .flatten()
        .take(1024)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name.ends_with(".yml") || name.ends_with(".yaml"))
        .collect();
    for name in files.into_iter().take(FILES) {
        let file = format!("{DIR}/{name}");
        for doc in read(root, &file).unwrap_or_default() {
            let Some(jobs) = doc.at("jobs") else { continue };
            for (name, job) in jobs.fields.iter().take(JOBS) {
                for choice in matrix(job) {
                    workflow(&file, name, &doc, job, &choice, found);
                }
            }
        }
    }
}

fn matrix(job: &Node) -> Vec<Choice> {
    let Some(matrix) = job.at("strategy.matrix") else {
        return vec![Choice::new()];
    };
    let mut base = vec![Choice::new()];
    let mut keys = BTreeSet::new();
    for (key, values) in &matrix.fields {
        if matches!(key.as_str(), "include" | "exclude") || values.list.is_empty() {
            continue;
        }
        keys.insert(key.as_str());
        base = base
            .iter()
            .flat_map(|choice| {
                values.list.iter().map(move |value| {
                    let mut next = choice.clone();
                    flat(key, value, &mut next);
                    next
                })
            })
            .take(COMBINATIONS)
            .collect();
    }
    let mut extra = Vec::new();
    for item in matrix.items("include") {
        let mut entry = Choice::new();
        for (key, value) in &item.fields {
            flat(key, value, &mut entry);
        }
        let mut joined = false;
        for choice in base.iter_mut().filter(|_| !keys.is_empty()) {
            let agrees = entry
                .iter()
                .filter(|(key, _)| keys.contains(key.split('.').next().unwrap_or(key)))
                .all(|(key, value)| choice.get(key) == Some(value));
            if agrees {
                choice.extend(entry.clone());
                joined = true;
            }
        }
        if !joined {
            extra.push(entry);
        }
    }
    if keys.is_empty() && !extra.is_empty() {
        base.clear();
    }
    base.extend(extra);
    base.truncate(COMBINATIONS);
    base
}

fn environment(node: &Node, vars: &mut Vars) {
    if let Some(env) = node.at("env") {
        for (key, value) in &env.fields {
            vars.set(key, &value.text);
            vars.set(&format!("env.{key}"), &value.text);
        }
    }
}

fn workflow(file: &str, name: &str, doc: &Node, job: &Node, choice: &Choice, found: &mut Found) {
    let mut vars = Vars::default();
    for key in ["GITHUB_WORKSPACE", "github.workspace"] {
        vars.set(key, paths::ROOT);
    }
    for (key, value) in choice {
        vars.set(&format!("matrix.{key}"), value);
    }
    environment(doc, &mut vars);
    environment(job, &mut vars);
    for step in job.items("steps") {
        let at = (file, step.line, name);
        let mut local = vars.clone();
        environment(step, &mut local);
        let dir = [step.get("working-directory")]
            .into_iter()
            .chain([job, doc].map(|n| n.get("defaults.run.working-directory")))
            .find(|s| !s.is_empty())
            .unwrap_or("");
        let run = step.get("run");
        if !run.is_empty() {
            if let Some(dir) = paths::join("", &shell::text(dir, &local)) {
                found.script(at, run, &mut local, &dir);
            }
            continue;
        }
        let action = step.get("uses").split('@').next().unwrap_or("");
        let value = |key: &str| {
            let raw = step.at("with").and_then(|w| w.fields.get(key));
            shell::text(raw.map_or("", |n| n.text.as_str()), &local)
        };
        match action {
            "docker/metadata-action" => {
                let id = step.get("id");
                if !id.is_empty() {
                    let names = value("images");
                    let names = names
                        .split(['\n', ','])
                        .map(|s| s.trim().trim_start_matches("name="))
                        .filter(|s| !s.is_empty() && !s.contains('='))
                        .collect::<Vec<_>>()
                        .join("\n");
                    vars.set(&format!("steps.{id}.outputs.tags"), &names);
                }
            }
            "docker/build-push-action" => {
                let Some(context) = paths::join("", &value("context")) else {
                    continue;
                };
                let docker = value("file");
                let docker = if docker.is_empty() {
                    paths::join(&context, "Dockerfile")
                } else {
                    paths::join("", &docker)
                };
                let Some(docker) = docker else { continue };
                let images = value("tags")
                    .split(['\n', ','])
                    .filter_map(|tag| images::reference(tag.trim()))
                    .take(16)
                    .collect();
                found.build(at, docker, context, images);
            }
            _ => {}
        }
    }
}
