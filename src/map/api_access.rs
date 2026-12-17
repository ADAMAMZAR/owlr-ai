//! Authentication evidence has to come from an observed dependency or guard.
//! A setup classification stays separate even when every use can be resolved.
use super::{
    api::{self, Handler},
    native::ident,
    python::{Unit, assignment, attr, children, text},
    router,
    scan::Project,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

#[derive(Clone, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Access {
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub declared: BTreeSet<String>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub hints: BTreeSet<String>,
}

impl Access {
    pub fn empty(&self) -> bool {
        self.declared.is_empty() && self.hints.is_empty()
    }

    pub fn extend(&mut self, other: &Self) {
        self.declared.extend(other.declared.iter().cloned());
        self.hints.extend(other.hints.iter().cloned());
    }
}

#[derive(Default)]
pub(super) struct Requirements {
    pub security: Vec<String>,
    pub dependencies: Vec<String>,
}

pub(super) fn requirements(unit: &Unit, s: &str, node: Option<Node>) -> Requirements {
    let mut handler = Handler::default();
    if let Some(n) = node {
        api::inspect_calls(unit, s, n, &mut handler, true);
    }
    Requirements {
        security: handler.security,
        dependencies: handler.dependencies,
    }
}

#[derive(Default)]
pub(super) struct Declarations {
    pub scopes: BTreeMap<String, Requirements>,
    pub functions: BTreeMap<String, Requirements>,
    pub decorators: BTreeMap<String, Vec<String>>,
    schemes: BTreeMap<String, &'static str>,
}

pub(super) fn collect(unit: &mut Unit, s: &str, root: Node) {
    for n in children(root).filter(|n| !n.has_error()) {
        if let Some(a) = assignment(n)
            && let Some(key) = attr(s, a, "left").filter(|v| ident(v))
        {
            unit.auth.schemes.remove(key);
            if let Some(expr) = a.child_by_field_name("right")
                && let Some(name) = attr(s, expr, "function")
                && let Some(scheme) = api::scheme_name(unit, name)
            {
                unit.auth.schemes.insert(key.into(), scheme);
            }
        }
        let func = n.child_by_field_name("definition").unwrap_or(n);
        if func.kind() != "function_definition" {
            continue;
        }
        let Some(id) = attr(s, func, "name") else {
            continue;
        };
        let req = requirements(unit, s, func.child_by_field_name("parameters"));
        unit.auth.functions.insert(id.into(), req);
        if n.kind() == "decorated_definition" {
            let decorators = children(n)
                .filter(|d| d.kind() == "decorator")
                .filter_map(|d| d.named_child(0))
                .map(|v| attr(s, v, "function").unwrap_or_else(|| text(s, v)))
                .filter(|name| name.len() <= 120 && name.split('.').all(ident))
                .take(16)
                .map(str::to_string)
                .collect();
            unit.auth.decorators.insert(id.into(), decorators);
        }
    }
}

pub(super) fn trace(p: &Project, file: &str, requirements: &Requirements) -> Access {
    let mut result = Access::default();
    let mut pending = vec![(file.to_string(), requirements)];
    let mut visited = BTreeSet::new();
    while let Some((file, req)) = pending.pop() {
        result.declared.extend(req.security.iter().cloned());
        for dep in req.dependencies.iter().chain(&req.security).take(48) {
            if visited.len() == 64 {
                return result;
            }
            let Some((target, id)) = router::symbol(p, &file, dep) else {
                continue;
            };
            if !visited.insert((target.clone(), id.clone())) {
                continue;
            }
            let Some(unit) = p.python.get(&target) else {
                continue;
            };
            if let Some(scheme) = unit.auth.schemes.get(&id) {
                result.declared.insert((*scheme).into());
            } else if let Some(next) = unit.auth.functions.get(&id) {
                if p.config.api.guard(&target, &id) {
                    result.hints.insert(id);
                }
                pending.push((target, next));
            }
        }
    }
    result
}

pub(super) fn scope(p: &Project, file: &str, name: &str) -> Access {
    p.python
        .get(file)
        .and_then(|u| u.auth.scopes.get(name))
        .map_or_else(Access::default, |req| trace(p, file, req))
}

pub(super) fn handler(p: &Project, file: &str, name: &str, h: &Handler) -> Access {
    let mut access = trace(
        p,
        file,
        &Requirements {
            security: h.security.clone(),
            dependencies: h.dependencies.clone(),
        },
    );
    if let Some(decorators) = p.python[file].auth.decorators.get(name) {
        for decorator in decorators {
            if let Some((target, id)) = router::symbol(p, file, decorator)
                && p.config.api.guard(&target, &id)
                && p.python
                    .get(&target)
                    .is_some_and(|u| u.auth.functions.contains_key(&id))
            {
                access.hints.insert(id);
            }
        }
    }
    access
}
