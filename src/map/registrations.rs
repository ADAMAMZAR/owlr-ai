//! Setup selects a definition, never its arguments or its results. Compile the
//! current definition again before inspecting callers in its package.
use super::{classify::Role, config, native, python, scan::Project};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Parser;

mod bindings;
mod calls;
mod probes;

pub(super) use probes::Probe;

/// Saved conventions. Reviews page through every candidate.
pub(super) const LIMIT: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Http,
    Websocket,
    Mount,
    Router,
    Store,
    Workflow,
    Command,
    Page,
}

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Hint {
    pub(super) kind: Kind,
    pub(super) file: String,
    pub(super) name: String,
}

impl Hint {
    pub(super) fn valid(&self) -> bool {
        config::safe_path(&self.file)
            && self.file.len() <= 150
            && self.file.ends_with(if self.kind == Kind::Page {
                ".dart"
            } else {
                ".py"
            })
            && self.name.len() <= 64
            && self.name.is_ascii()
            && native::ident(&self.name)
    }
}

#[derive(Serialize)]
pub(super) struct Candidate {
    #[serde(flatten)]
    pub hint: Hint,
    uses: usize,
}

pub(super) fn select(choices: &[Candidate], ids: Vec<usize>) -> Option<Vec<Hint>> {
    if ids.len() > LIMIT {
        return None;
    }
    let mut hints = BTreeSet::new();
    for index in ids {
        if !hints.insert(choices.get(index)?.hint.clone()) {
            return None;
        }
    }
    Some(hints.into_iter().collect())
}

pub(super) fn checked(
    hints: Vec<Hint>,
    files: &BTreeSet<String>,
    warnings: &mut Vec<String>,
) -> BTreeSet<Hint> {
    let count = hints.len();
    let mut valid = BTreeSet::new();
    if count <= LIMIT {
        valid.extend(
            hints
                .into_iter()
                .filter(|h| h.valid() && files.contains(&h.file)),
        );
    }
    if valid.len() != count {
        warnings.push("Ignored missing, duplicate or invalid registration hints".into());
    }
    valid
}

#[derive(Default)]
pub(super) struct Facts {
    definitions: BTreeMap<String, bindings::Rule>,
    used: BTreeMap<Hint, usize>,
    pub unresolved: usize,
    pub import_lines: BTreeMap<String, usize>,
    pub routers: BTreeSet<String>,
    pub stores: Vec<(usize, &'static str, String)>,
    pub workflows: Vec<(usize, String, Hint)>,
    pub commands: Vec<(usize, String)>,
    replayed: bool,
}

pub(super) use bindings::Rules;

pub(super) fn extract(unit: &mut python::Unit, text: &str, root: tree_sitter::Node, rules: &Rules) {
    unit.review.definitions = bindings::definitions(unit, text, root);
    unit.review.replayed = !rules.is_empty();
    if !rules.is_empty()
        || text.contains("add_api_route")
        || text.contains("add_api_websocket_route")
        || text.contains("add_websocket_route")
    {
        calls::collect(unit, text, root, rules);
    }
}

fn source(p: &Project, file: &str) -> bool {
    p.roles.get(file) == Some(&Role::Source)
}

fn replay(p: &Project, file: &str, parser: &mut Parser, setup: bool) -> Option<python::Unit> {
    if !source(p, file) {
        return None;
    }
    let rules = bindings::resolve(p, file, setup);
    // A changed definition may have disappeared or stopped being a wrapper.
    // Rebuild its former callers from clean facts to retract the old results.
    if rules.is_empty() && (setup || !p.python[file].review.replayed) {
        return None;
    }
    let mut unit = python::parse_with(file, &p.texts[file], parser, &rules)?;
    let review = &mut unit.review;
    review.workflows.retain_mut(|(_, path, key)| {
        if let Some(target) = workflow(p, file, path) {
            *path = target;
            true
        } else {
            if let Some(count) = review.used.get_mut(key) {
                *count -= 1;
            }
            review.unresolved += 1;
            false
        }
    });
    review.used.retain(|_, count| *count > 0);
    Some(unit)
}

fn workflow(p: &Project, file: &str, path: &str) -> Option<String> {
    let path = path.strip_prefix("./").unwrap_or(path);
    if !config::safe_path(path) {
        return None;
    }
    let dir = file.rsplit_once('/').map_or("", |(dir, _)| dir);
    let owner = p.owner(file);
    let mut matches: BTreeSet<_> = [dir, owner, ""]
        .into_iter()
        .map(|base| {
            if base.is_empty() {
                path.to_owned()
            } else {
                format!("{base}/{path}")
            }
        })
        .filter(|f| p.roles.get(f) == Some(&Role::Workflow) && p.owner(f) == owner)
        .collect();
    if matches.len() == 1 {
        matches.pop_first()
    } else {
        None
    }
}

pub(super) fn refresh(p: &mut Project, parser: &mut Parser, changes: Option<&[String]>) {
    if !p.config.registrations.iter().any(|h| h.kind != Kind::Page)
        && !p.python.values().any(|unit| unit.review.replayed)
    {
        return;
    }
    let all = changes.is_none_or(|files| {
        p.config
            .registrations
            .iter()
            .any(|h| h.kind != Kind::Page && files.contains(&h.file))
    });
    let updated: Vec<_> = p
        .python
        .keys()
        .filter(|file| all || changes.is_some_and(|files| files.contains(file)))
        .filter_map(|file| replay(p, file, parser, false).map(|unit| (file.clone(), unit)))
        .collect();
    p.python.extend(updated);
}

pub(super) fn candidates(p: &Project) -> (Vec<Candidate>, Vec<Probe>) {
    let mut counts = super::flutter::candidates(p);
    let mut samples = BTreeMap::new();
    let mut parser = python::parser();
    for file in p.python.keys() {
        if let Some(unit) = replay(p, file, &mut parser, true) {
            for (hint, n) in unit.review.used {
                samples.entry(hint.clone()).or_insert(file);
                *counts.entry(hint).or_default() += n;
            }
        }
    }
    let mut choices: Vec<_> = counts
        .into_iter()
        .filter(|(hint, _)| hint.valid())
        .map(|(hint, uses)| Candidate { hint, uses })
        .collect();
    choices.sort_by_key(|c| std::cmp::Reverse(c.uses));
    let mut probes = Vec::new();
    choices.retain(|c| {
        let Some(rule) = p
            .python
            .get(&c.hint.file)
            .and_then(|u| u.review.definitions.get(&c.hint.name))
            .filter(|r| r.indirect)
        else {
            return true;
        };
        if probes.len() < LIMIT
            && let Some(file) = samples.get(&c.hint)
        {
            probes.push(Probe::new(c, rule, file));
        }
        false
    });
    (choices, probes)
}

pub(super) fn applied(p: &Project, hint: &Hint) -> bool {
    p.python
        .values()
        .any(|unit| unit.review.used.contains_key(hint))
}

pub(super) fn diagnostics(p: &Project, model: &mut super::model::Model) {
    let mut active = BTreeSet::new();
    let mut unresolved = 0;
    for unit in p.python.values() {
        active.extend(unit.review.used.keys());
        unresolved += unit.review.unresolved;
    }
    let stale = p
        .config
        .registrations
        .iter()
        .filter(|h| h.kind != Kind::Page && !active.contains(h))
        .count();
    if !active.is_empty() {
        model.sources.insert("registrations".into());
    }
    if stale != 0 {
        model.diagnostics.push(format!(
            "Registration hints without a current matching use: {stale}."
        ));
    }
    if unresolved != 0 {
        model.diagnostics.push(format!(
            "Skipped unresolved registrations: {unresolved}. Runtime values were not evaluated."
        ));
    }
}
