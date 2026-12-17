//! Reviewed API conventions. The agent can select indexes only. Every use
//! requires a fresh declaration, import, injection or decorator in the project.
use super::{classify, config, native, router, scan::Project};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Provider {
    file: String,
    name: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Hints {
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    roots: BTreeSet<String>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    guards: BTreeSet<Provider>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    domains: BTreeMap<String, String>,
}

/// Saved choices of each kind. The configuration file bounds them as well.
const MAX: usize = 4096;

fn present(files: &BTreeSet<String>, path: &str) -> bool {
    let prefix = format!("{path}/");
    config::safe_path(path)
        && (files.contains(path)
            || files
                .range(prefix.clone()..)
                .next()
                .is_some_and(|p| p.starts_with(&prefix)))
}

impl Hints {
    /// Adds later choices. A newer area for the same path wins.
    pub fn absorb(&mut self, newer: Self) {
        self.roots.extend(newer.roots);
        self.guards.extend(newer.guards);
        self.domains.extend(newer.domains);
    }

    pub fn empty(&self) -> bool {
        self.roots.is_empty() && self.guards.is_empty() && self.domains.is_empty()
    }

    pub fn checked(mut self, files: &BTreeSet<String>, warnings: &mut Vec<String>) -> Self {
        if self.roots.len() > MAX || self.guards.len() > MAX || self.domains.len() > MAX {
            warnings.push("Ignored oversized API setup hints".into());
            return Self::default();
        }
        let n = self.roots.len() + self.guards.len() + self.domains.len();
        self.roots
            .retain(|p| present(files, p) && !files.contains(p));
        self.guards.retain(|g| {
            config::safe_path(&g.file) && files.contains(&g.file) && eligible_symbol(&g.name)
        });
        self.domains
            .retain(|k, v| present(files, k) && present(files, v));
        if self.roots.len() + self.guards.len() + self.domains.len() != n {
            warnings.push("Skipped missing or invalid API setup paths or symbols".into());
        }
        self
    }

    pub fn domain(&self, p: &Project, file: &str) -> Option<&str> {
        if self.domains.is_empty() {
            return None;
        }
        let owner = p.owner(file);
        classify::ancestors(file)
            .take_while(|dir| dir.len() > owner.len())
            .find_map(|dir| self.domains.get(dir))
            .filter(|target| p.owner(target) == owner)
            .map(String::as_str)
    }

    pub fn guard(&self, file: &str, name: &str) -> bool {
        !self.guards.is_empty()
            && self.guards.contains(&Provider {
                file: file.into(),
                name: name.into(),
            })
    }

    pub fn target(&self, p: &Project, file: &str, module: &str) -> Option<String> {
        if self.roots.is_empty() || !module.split('.').all(native::ident) {
            return None;
        }
        let module = module.replace('.', "/");
        let mut paths = self
            .roots
            .iter()
            .flat_map(|dir| {
                [
                    format!("{dir}/{module}.py"),
                    format!("{dir}/{module}/__init__.py"),
                ]
            })
            .filter(|path| p.files.contains(path) && p.owner(path) == p.owner(file));
        let path = paths.next()?;
        paths.next().is_none().then_some(path)
    }
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Answers {
    roots: Vec<usize>,
    guards: Vec<usize>,
    domains: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    id: usize,
    group: usize,
}

#[derive(Serialize)]
struct Domain {
    path: String,
    service: String,
    handlers: usize,
}

#[derive(Default, Serialize)]
pub(super) struct Candidates {
    roots: Vec<(String, usize)>,
    guards: Vec<(Provider, usize)>,
    domains: Vec<Domain>,
}

impl Candidates {
    pub fn len(&self) -> usize {
        self.roots.len() + self.guards.len() + self.domains.len()
    }
    pub fn empty(&self) -> bool {
        self.len() == 0
    }

    /// Moves one choice to the front of `later`, for the next review page.
    pub fn defer(&mut self, other: usize, later: &mut Self) -> bool {
        if self.len() <= other {
            return false;
        }
        if self.domains.len() > self.guards.len() {
            later.domains.insert(0, self.domains.pop().unwrap());
        } else if self.guards.len() > self.roots.len() {
            later.guards.insert(0, self.guards.pop().unwrap());
        } else {
            later.roots.insert(0, self.roots.pop().unwrap());
        }
        true
    }

    /// Keeps the choices `keep` accepts by kind and identity.
    pub fn retain(&mut self, keep: impl Fn(&str, &str) -> bool) {
        self.roots.retain(|(path, _)| keep("api-root", path));
        self.guards.retain(|(g, _)| keep("api-guard", &format!("{}#{}", g.file, g.name)));
        self.domains.retain(|d| keep("api-area", &d.path));
    }

    /// Stable identities of the choices, for review fingerprints.
    pub fn keys(&self) -> impl Iterator<Item = (&'static str, String)> + '_ {
        let roots = self.roots.iter().map(|(path, _)| ("api-root", path.clone()));
        let guards = self.guards.iter().map(|(g, _)| ("api-guard", format!("{}#{}", g.file, g.name)));
        let domains = self.domains.iter().map(|d| ("api-area", d.path.clone()));
        roots.chain(guards).chain(domains)
    }

    pub fn validate(&self, answer: Answers) -> Option<Hints> {
        let mut hints = Hints::default();
        for index in answer.roots {
            if !hints.roots.insert(self.roots.get(index)?.0.clone()) {
                return None;
            }
        }
        for index in answer.guards {
            if !hints.guards.insert(self.guards.get(index)?.0.clone()) {
                return None;
            }
        }
        for choice in answer.domains {
            let item = self.domains.get(choice.id)?;
            let group = self.domains.get(choice.group)?;
            if group.service != item.service
                || hints
                    .domains
                    .insert(item.path.clone(), group.path.clone())
                    .is_some()
            {
                return None;
            }
        }
        // Keep anchors stable. A chain or a cycle does not define one area.
        for anchor in hints.domains.values() {
            if hints
                .domains
                .get(anchor)
                .is_some_and(|other| other != anchor)
            {
                return None;
            }
        }
        Some(hints)
    }
}

fn eligible(path: &str) -> bool {
    path.len() <= 150 && config::safe_path(path)
}

fn eligible_symbol(name: &str) -> bool {
    name.len() <= 64 && name.is_ascii() && native::ident(name)
}

// Start at actual registration sites. Unrelated Python functions using
// dependency injection must not contribute names to the reviewed prompt.
fn collect_guards(p: &Project, guards: &mut BTreeMap<Provider, usize>, file: &str, name: &str) {
    let mut pending = vec![(file.to_string(), name.to_string())];
    let mut visited = BTreeSet::new();
    while let Some((file, name)) = pending.pop() {
        if visited.len() == 64 {
            break;
        }
        let Some((target, id)) = router::symbol(p, &file, &name) else {
            continue;
        };
        let Some(req) = p
            .python
            .get(&target)
            .and_then(|u| u.auth.functions.get(&id))
        else {
            continue;
        };
        if !eligible(&target)
            || !eligible_symbol(&id)
            || p.roles.get(&target) == Some(&classify::Role::Test)
            || !visited.insert((target.clone(), id.clone()))
        {
            continue;
        }
        pending.extend(
            req.dependencies
                .iter()
                .take(48)
                .map(|d| (target.clone(), d.clone())),
        );
        *guards
            .entry(Provider {
                file: target,
                name: id,
            })
            .or_default() += 1;
    }
}

pub(super) fn candidates(p: &Project) -> Candidates {
    let mut guards = BTreeMap::<Provider, usize>::new();
    let mut unresolved = BTreeSet::new();
    let mut domains = BTreeMap::<String, usize>::new();
    let mut count = |file: &str, n: usize| {
        if n == 0 || !eligible(file) || p.roles.get(file) == Some(&classify::Role::Test) {
            return;
        }
        for path in classify::ancestors(file)
            .take(2)
            .take_while(|x| x.len() > p.owner(file).len())
        {
            *domains.entry(path.into()).or_default() += n;
        }
    };
    for (file, unit) in &p.python {
        if p.roles.get(file) == Some(&classify::Role::Test) {
            continue;
        }
        count(file, unit.endpoints.len());
        for mount in &unit.mounts {
            if let Some(module) = router::module(unit, &mount.child)
                && !module.starts_with('.')
                && native::python_target(p, file, &module).is_none()
            {
                unresolved.insert((p.owner(file), module.replace('.', "/")));
            }
        }
        let injections = unit
            .auth
            .scopes
            .values()
            .chain(unit.mounts.iter().map(|m| &m.requirements))
            .flat_map(|req| req.dependencies.iter())
            .chain(unit.endpoints.iter().flat_map(|e| &e.details.dependencies));
        let decorators = unit
            .endpoints
            .iter()
            .filter_map(|e| unit.auth.decorators.get(&e.handler))
            .flatten();
        for name in injections.chain(decorators) {
            collect_guards(p, &mut guards, file, name);
        }
    }
    for (file, body) in p.code_files() {
        count(file, super::routes::scan(p, file, body).len());
    }
    let mut roots = BTreeMap::<String, usize>::new();
    if !unresolved.is_empty() {
        for file in p.python.keys() {
            let Some(module) = file
                .strip_suffix("/__init__.py")
                .or_else(|| file.strip_suffix(".py"))
            else {
                continue;
            };
            for (i, _) in module.match_indices('/').rev().take(12) {
                let (root, suffix) = (&module[..i], &module[i + 1..]);
                if eligible(root) && unresolved.contains(&(p.owner(file), suffix.to_string())) {
                    *roots.entry(root.into()).or_default() += 1;
                }
            }
        }
    }
    // One source file has nothing to group. Keep its path out of this question.
    let mut sources = BTreeMap::<&str, usize>::new();
    for path in domains.keys().filter(|path| p.files.contains(*path)) {
        *sources.entry(p.owner(path)).or_default() += 1;
    }
    let mut domains = domains
        .into_iter()
        .filter(|(path, n)| {
            sources.get(p.owner(path)).copied().unwrap_or(0) > 1
                && (p.files.contains(path) || *n > 1)
        })
        .map(|(path, handlers)| Domain {
            service: p.owner(&path).into(),
            path,
            handlers,
        })
        .collect::<Vec<_>>();
    domains.sort_by_key(|d| std::cmp::Reverse(d.handlers));
    let mut guards = guards.into_iter().collect::<Vec<_>>();
    guards.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    Candidates {
        roots: roots.into_iter().collect(),
        guards,
        domains,
    }
}
