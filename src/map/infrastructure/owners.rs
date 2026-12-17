//! Which component runs in a container. Evidence comes from what the image
//! copies, never from a service that happens to have a similar name.
use super::{Basis, Runs, paths};
use crate::map::{config::Kind, scan::Project};
use std::collections::{BTreeMap, BTreeSet};

/// Sources of `COPY` and `ADD` that come from the build context.
pub(super) fn copies(body: &str) -> Vec<String> {
    let mut found = BTreeSet::new();
    let mut lines = body.lines();
    while let Some(first) = lines.next() {
        let mut line = first.trim().to_owned();
        if line.starts_with('#') {
            continue;
        }
        while line.ends_with('\\') && line.len() < 8192 {
            line.pop();
            let Some(next) = lines.next() else { break };
            if !next.trim_start().starts_with('#') {
                line.push(' ');
                line += next.trim();
            } else {
                line.push('\\');
            }
        }
        let Some((word, mut rest)) = line.split_once(char::is_whitespace) else {
            continue;
        };
        if !word.eq_ignore_ascii_case("COPY") && !word.eq_ignore_ascii_case("ADD") {
            continue;
        }
        let mut external = false;
        rest = rest.trim_start();
        while rest.starts_with("--") {
            external |= rest.starts_with("--from=");
            rest = rest
                .split_once(char::is_whitespace)
                .map_or("", |(_, tail)| tail.trim_start());
        }
        if external || rest.starts_with("<<") {
            continue;
        }
        let mut sources: Vec<String> = if rest.starts_with('[') {
            serde_json::from_str(rest).unwrap_or_default()
        } else {
            rest.split_whitespace()
                .map(|s| s.trim_matches(['"', '\'']).to_owned())
                .collect()
        };
        sources.pop();
        for source in sources {
            // Context paths may start with a slash, which still means its root.
            let path = source.trim_start_matches('/');
            if !source.contains("://") && !source.contains('$') && found.len() < 256 {
                found.insert(if path.is_empty() { "." } else { path }.to_owned());
            }
        }
    }
    found.into_iter().collect()
}

pub(super) struct Owners<'a> {
    project: &'a Project,
    components: BTreeSet<&'a str>,
}

enum Source<'a> {
    /// A path that belongs to one component.
    Inside(&'a str),
    /// A folder that contains components.
    Above(String),
    Unknown,
}

impl<'a> Owners<'a> {
    /// `components` are the owners that the map shows. The root stands for the
    /// whole project only when there is nothing more specific.
    pub fn new(project: &'a Project, mut components: BTreeSet<&'a str>) -> Self {
        if components.len() > 1 {
            components.remove("");
        }
        Self {
            project,
            components,
        }
    }

    pub fn get(&self, path: &str) -> Option<&'a str> {
        self.components.get(path).copied()
    }

    fn runnable(&self, component: &str) -> bool {
        !matches!(
            self.project.config.components.get(component).map(|c| &c.kind),
            Some(Kind::Library | Kind::Infrastructure | Kind::Configuration | Kind::Domain)
        )
    }

    fn of(&self, file: &str) -> Option<&'a str> {
        let mut dir = file;
        while let Some((parent, _)) = dir.rsplit_once('/') {
            if let Some(found) = self.get(parent) {
                return Some(found);
            }
            dir = parent;
        }
        self.get("")
    }

    fn folder(&self, path: &str) -> bool {
        let prefix = format!("{path}/");
        path.is_empty()
            || self
                .project
                .files
                .range(prefix.clone()..)
                .next()
                .is_some_and(|f| f.starts_with(&prefix))
    }

    fn below(&self, dir: &str) -> impl Iterator<Item = &'a str> {
        let prefix = if dir.is_empty() {
            String::new()
        } else {
            format!("{dir}/")
        };
        self.components
            .iter()
            .copied()
            .filter(move |c| c.starts_with(&prefix))
    }

    fn source(&self, context: &str, copy: &str) -> Source<'a> {
        // A pattern such as `package*.json` selects files, not the folder.
        let fixed = copy.split(['*', '?', '[']).next().unwrap_or(copy);
        let pattern = fixed.len() != copy.len();
        let fixed = if pattern {
            paths::parent(fixed)
        } else {
            fixed.trim_end_matches('/')
        };
        let Some(path) = paths::join(context, fixed) else {
            return Source::Unknown;
        };
        let probe = if self.project.files.contains(&path) {
            path.clone()
        } else {
            format!("{path}/-").trim_start_matches('/').to_owned()
        };
        match self.of(&probe) {
            Some(owner) => Source::Inside(owner),
            _ if !pattern && self.folder(&path) => Source::Above(path),
            _ => Source::Unknown,
        }
    }

    /// The build context when no build declares it: the folder of the file or
    /// the root, whichever contains what the file copies.
    fn context(&self, file: &str, copies: &[String]) -> Option<String> {
        let present = |dir: &str| {
            let exists = |p: String| self.project.files.contains(&p) || self.folder(&p);
            let copies = copies.iter().filter(|copy| !matches!(copy.as_str(), "." | "./"));
            copies
                .filter(|copy| paths::join(dir, copy).is_some_and(exists))
                .count()
        };
        let folder = paths::parent(file);
        let dir = if present("") > present(folder) { "" } else { folder };
        (!copies.is_empty()).then(|| dir.to_owned())
    }

    pub fn dockerfile(
        &self,
        file: &str,
        copies: &[String],
        contexts: &BTreeSet<&str>,
    ) -> Option<Runs> {
        let own = self.of(file);
        let guess = self.context(file, copies);
        let mut votes = BTreeMap::<&str, usize>::new();
        let mut above = BTreeSet::new();
        let guess = contexts.is_empty().then_some(guess.as_deref()).flatten();
        for context in contexts.iter().copied().chain(guess) {
            for copy in copies {
                match self.source(context, copy) {
                    Source::Inside(owner) => *votes.entry(owner).or_default() += 1,
                    Source::Above(dir) => {
                        above.insert(dir);
                    }
                    Source::Unknown => {}
                }
            }
        }
        let found = |component: &str, basis, candidate| {
            Some(Runs {
                component: component.into(),
                basis,
                candidate,
            })
        };
        let covered = |c: &str| above.iter().any(|dir| self.below(dir).any(|b| b == c));
        if let Some(own) = own.filter(|c| votes.contains_key(c) || covered(c)) {
            return found(own, Basis::Copy, false);
        }
        if votes.keys().any(|c| self.runnable(c)) {
            votes.retain(|c, _| self.runnable(c));
        }
        let most = votes.values().max().copied().unwrap_or(0);
        let mut best = votes.iter().filter(|(_, n)| **n == most);
        if let (Some((component, _)), None) = (best.next(), best.next()) {
            return found(component, Basis::Copy, votes.len() > 1);
        }
        if votes.is_empty() {
            let all: BTreeSet<_> = above
                .iter()
                .flat_map(|dir| self.below(dir))
                .filter(|c| self.runnable(c))
                .collect();
            if let (Some(component), 1) = (all.first(), all.len()) {
                return found(component, Basis::Copy, self.components.len() > 1);
            }
            if above.is_empty() {
                return found(own?, Basis::Location, true);
            }
        }
        None
    }

    /// A development container can mount the sources instead of copying them.
    pub fn mount(&self, dirs: &BTreeSet<String>) -> Option<Runs> {
        let found: BTreeSet<_> = dirs
            .iter()
            .filter_map(|dir| self.get(dir).or_else(|| self.get(dir.strip_suffix("/src")?)))
            .filter(|c| self.runnable(c))
            .collect();
        (found.len() == 1).then(|| Runs {
            component: (*found.first().unwrap()).into(),
            basis: Basis::Mount,
            candidate: true,
        })
    }
}

/// Whether an image takes code from `dir` and nothing from its neighbours.
pub(super) fn own_sources(p: &Project, dir: &str, copies: &[String], contexts: &BTreeSet<&str>) -> bool {
    let prefix = format!("{dir}/");
    let code = |file: &&String| {
        let language = crate::map::inventory::language(file);
        language.is_some_and(|l| !matches!(l, "sql" | "prisma" | "bpmn" | "dmn" | "xml" | "json" | "toml" | "yaml"))
    };
    if !p.files.range(prefix.clone()..).take_while(|file| file.starts_with(&prefix)).any(|file| code(&file)) {
        return false;
    }
    let mut inside = false;
    for context in contexts {
        for copy in copies {
            let fixed = copy.split(['*', '?', '[']).next().unwrap_or(copy);
            let Some(path) = paths::join(context, fixed.trim_end_matches('/')) else { continue };
            if path == dir || path.starts_with(&prefix) {
                inside = true;
            } else if path.is_empty() || p.files.contains(&path) || p.files.range(format!("{path}/")..).next().is_some_and(|f| f.starts_with(&format!("{path}/"))) {
                return false;
            }
        }
    }
    inside
}

#[test]
fn copies_keep_only_sources_from_the_build_context() {
    let body = "FROM a\n# COPY no /\nCOPY --chown=1 api/ shared \\\n  # note\n  web/*.json /app\nADD [\"one file\", \"/x\"]\nCOPY --from=build /out /out\nADD https://example.test/a /a\nCOPY $SRC /x\nCOPY / /all\nCOPY <<EOF /y\nEOF\n";
    assert_eq!(copies(body), [".", "api/", "one file", "shared", "web/*.json"]);
}
