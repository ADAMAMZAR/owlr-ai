//! File-level facts survive aggregation and can be inspected even when the
//! other endpoint is in another component. The identities exclude line numbers.
use super::{Imports, model::Model};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Relation {
    Import,
    Call,
    Http,
    Navigation,
    Workflow,
    Export,
    Part,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Dependency {
    pub from: String,
    pub to: String,
    pub kind: Relation,
    pub sources: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    /// Imported or hinted evidence that cannot establish a verified dependency.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub candidate: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Symbol {
    pub name: String,
    pub kind: String,
    pub line: usize,
}

#[derive(Default)]
pub struct Evidence(BTreeMap<(String, String, Relation), Dependency>);

impl Evidence {
    /// Every recorded link, for lookups that show them without adopting them.
    pub(super) fn links(&self) -> impl Iterator<Item = &Dependency> {
        self.0.values()
    }

    pub fn record(
        &mut self,
        from: &str,
        to: &str,
        kind: Relation,
        source: &str,
        line: Option<usize>,
        candidate: bool,
    ) {
        if from == to {
            return;
        }
        let edge = self
            .0
            .entry((from.into(), to.into(), kind))
            .or_insert_with(|| Dependency {
                from: from.into(),
                to: to.into(),
                kind,
                sources: BTreeSet::new(),
                line: None,
                candidate: true,
            });
        edge.sources.insert(source.into());
        edge.candidate &= candidate;
        if (!candidate || edge.candidate)
            && let Some(n) = line
        {
            edge.line = Some(edge.line.map_or(n, |old| old.min(n)));
        }
    }

    pub fn finish(mut self, imports: &Imports, model: &mut Model) {
        for (file, targets) in &imports.forward {
            for target in targets {
                self.record(file, target, Relation::Import, "js-ts", None, false);
            }
        }
        let routes: BTreeMap<_, _> = model
            .routes
            .iter()
            .filter(|r| r.http_target())
            .map(|r| (r.key(), &r.file))
            .collect();
        for call in &model.client_calls {
            if let Some(target) = call.route.as_ref().and_then(|id| routes.get(id)) {
                self.record(
                    &call.file,
                    target,
                    Relation::Http,
                    "http-match",
                    Some(call.line),
                    false,
                );
            }
        }
        for call in &model.possible_calls {
            if let Some(file) = call.route.as_ref().and_then(|id| routes.get(id)) {
                self.record(
                    &call.file,
                    file,
                    Relation::Http,
                    "http-wrapper",
                    Some(call.line),
                    true,
                );
            }
        }
        let pages: BTreeMap<_, _> = model
            .pages
            .iter()
            .map(|p| ((&p.package, &p.path), &p.file))
            .collect();
        for link in &model.navigation {
            if let Some(target) = pages.get(&(&link.package, &link.to)) {
                self.record(
                    &link.via,
                    target,
                    Relation::Navigation,
                    "navigation",
                    None,
                    false,
                );
            }
        }
        for edge in self.0.into_values() {
            let (Some(source), Some(target)) =
                (model.files.get(&edge.from), model.files.get(&edge.to))
            else {
                continue;
            };
            if !edge.candidate
                && source != target
                && !matches!(edge.kind, Relation::Http | Relation::Navigation)
            {
                model
                    .modules
                    .entry(source.clone())
                    .or_default()
                    .insert(target.clone());
            }
            model.dependencies.push(edge);
        }
    }
}
