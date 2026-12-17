//! Evaluate finite, unconditional registration sites. No Python execution,
//! attribute probing or runtime configuration lookup.
use super::bindings::{self, Action, Methods, Rule, Rules, arg, string, verb};
use crate::map::{
    api,
    native::ident,
    python::{Endpoint, Unit, argument, assignment, attr, children, members, text},
    router::{self, Part, Prefix},
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

type Values<'t> = BTreeMap<String, Node<'t>>;

#[derive(Default)]
struct Scope<'a, 't> {
    functions: BTreeMap<&'a str, Node<'t>>,
    constants: BTreeMap<&'a str, Node<'t>>,
    receivers: BTreeSet<&'a str>,
    parsers: BTreeSet<&'a str>,
    subparsers: BTreeSet<&'a str>,
    shadowed: BTreeSet<&'a str>,
}

fn substitute<'t>(s: &str, n: Node<'t>, args: &Values<'t>) -> Node<'t> {
    args.get(text(s, n)).copied().unwrap_or(n)
}

fn bind<'t>(s: &str, call: Node<'t>, rule: &Rule, outer: &Values<'t>) -> Option<Values<'t>> {
    let mut args = Values::new();
    for (i, n) in children(call.child_by_field_name("arguments")?).enumerate() {
        let (key, node) = match n.kind() {
            "dictionary_splat" | "list_splat" => return None,
            "keyword_argument" => (attr(s, n, "name")?, n.child_by_field_name("value")?),
            _ => (rule.params.get(i)?.as_str(), n),
        };
        if !rule.params.iter().any(|p| p == key)
            || args
                .insert(key.into(), substitute(s, node, outer))
                .is_some()
        {
            return None;
        }
    }
    (args.len() == rule.params.len()).then_some(args)
}

impl<'a, 't> Scope<'a, 't> {
    fn verbs(&self, s: &str, n: Node<'t>, outer: &Values<'t>) -> Option<Vec<String>> {
        let list = substitute(s, n, outer);
        let list = if list.kind() == "identifier" {
            *self.constants.get(text(s, list))?
        } else {
            list
        };
        bindings::items(list)?
            .into_iter()
            .map(|n| verb(string(s, substitute(s, n, outer))?))
            .collect()
    }

    fn path(&self, s: &str, parts: &Prefix, args: &Values, local: bool) -> Option<String> {
        let mut path = String::new();
        for part in parts {
            match part {
                Part::Literal(value) => path.push_str(value),
                Part::Symbol(name) => {
                    let mut n = if let Some(n) = args.get(name) {
                        *n
                    } else if local {
                        *self.constants.get(name.as_str())?
                    } else {
                        return None;
                    };
                    if n.kind() == "identifier" {
                        n = *self.constants.get(text(s, n))?;
                    }
                    path.push_str(string(s, n)?);
                }
            }
        }
        (path.len() <= 1024
            && (path.is_empty() || path.starts_with('/'))
            && !path.starts_with("//")
            && !path.contains(['?', '#', '\n', '\r', '\\']))
        .then_some(path)
    }

    fn handler(&self, unit: &Unit, s: &str, n: Node<'t>) -> Option<Node<'t>> {
        let name = text(s, n);
        if name.len() > 160 || !name.split('.').all(ident) {
            return None;
        }
        if let Some(&function) = self.functions.get(name) {
            return Some(function);
        }
        // External callbacks only have a registration span in this file.
        let base = name.split('.').next()?;
        (unit
            .review
            .import_lines
            .get(base)
            .is_some_and(|&line| line > 0 && line <= n.start_position().row)
            && !self.shadowed.contains(base))
        .then_some(n)
    }

    fn direct(&self, u: &mut Unit, s: &str, call: Node<'t>, outer: &Values<'t>) -> Option<()> {
        let func = call.child_by_field_name("function")?;
        let receiver = attr(s, func, "object")?;
        let op = attr(s, func, "attribute")?;
        if !self.receivers.contains(receiver)
            || !matches!(
                op,
                "add_api_route" | "add_api_websocket_route" | "add_websocket_route"
            )
        {
            return None;
        }
        let add = || -> Option<_> {
            if children(call.child_by_field_name("arguments")?)
                .any(|a| matches!(a.kind(), "dictionary_splat" | "list_splat"))
            {
                return None;
            }
            let path = self.path(s, &router::parts(s, arg(s, call, "path", 0)?)?, outer, true)?;
            let target = substitute(s, arg(s, call, "endpoint", 1)?, outer);
            let def = self.handler(u, s, target)?;
            let verbs = if op == "add_api_route" {
                self.verbs(s, argument(s, call, "methods")?, outer)?
            } else {
                vec!["WS".into()]
            };
            (!path.is_empty() && !verbs.is_empty()).then_some((path, target, def, verbs))
        };
        let Some((path, target, def, verbs)) = add() else {
            u.review.unresolved += 1;
            return None;
        };
        for method in verbs {
            u.endpoints.push(Endpoint {
                details: api::handler(u, s, call, Some(call), def),
                registration: false,
                receiver_file: None,
                line: call.start_position().row + 1,
                receiver: receiver.into(),
                protocol: (method == "WS").then_some("ws"),
                method,
                path: path.clone(),
                handler: text(s, target).into(),
            });
        }
        Some(())
    }

    // Inside a function we can identify a client call or a file reference.
    // We cannot assume the function ever registers a route or a command.
    fn references(&self, u: &mut Unit, s: &str, def: Node<'t>, rules: &Rules) -> Option<()> {
        let mut locals = BTreeSet::new();
        for param in children(def.child_by_field_name("parameters")?) {
            let name = match param.kind() {
                "identifier" => text(s, param),
                "typed_parameter" => text(s, param.named_child(0)?),
                "default_parameter" | "typed_default_parameter" => attr(s, param, "name")?,
                _ => return None,
            };
            if !ident(name) {
                return None;
            }
            locals.insert(name);
        }
        let mut sites = Vec::new();
        for stmt in members(def) {
            let call = if let Some(a) = assignment(stmt) {
                let name = attr(s, a, "left")?;
                if !ident(name) {
                    return None;
                }
                locals.insert(name);
                a.child_by_field_name("right")?
            } else if matches!(stmt.kind(), "return_statement" | "expression_statement") {
                stmt.named_child(0)?
            } else {
                return None;
            };
            if call.kind() == "call"
                && let Some(name) = attr(s, call, "function")
                && rules.get(name).is_some_and(|(_, r)| {
                    matches!(r.action, Action::Store(_) | Action::Workflow(_))
                })
            {
                sites.push((name.split('.').next()?, call));
            }
        }
        for (alias, call) in sites {
            if !locals.contains(alias) {
                self.invoke(u, s, Site::call(call), rules, &Values::new());
            }
        }
        Some(())
    }

    fn invoke(&self, u: &mut Unit, s: &str, site: Site<'t>, rules: &Rules, outer: &Values<'t>) {
        let call = site.call;
        if call.kind() != "call" || call.has_error() {
            return;
        }
        let Some(name) = attr(s, call, "function") else {
            return;
        };
        let Some((hint, rule)) = rules.get(name) else {
            if site.decorator.is_none() {
                self.direct(u, s, call, outer);
            }
            return;
        };
        let local = u.review.definitions.contains_key(name);
        let line = call.start_position().row + 1;
        let base = name.split('.').next().unwrap();
        if (local && line <= rule.line)
            || self.shadowed.contains(base)
            || (!local
                && !u
                    .review
                    .import_lines
                    .get(base)
                    .is_some_and(|&n| n > 0 && n < line))
        {
            return;
        }
        let mut apply = || -> Option<()> {
            let args = bind(s, call, rule, outer)?;
            let value = |key: &str| {
                if let Some(n) = args.get(key) {
                    Some(text(s, *n).to_owned())
                } else if local {
                    Some(key.to_owned())
                } else {
                    None
                }
            };
            match &rule.action {
                Action::Route {
                    receiver,
                    path,
                    methods,
                    handler,
                } => {
                    let receiver = if rule.remote_receiver {
                        receiver.clone()
                    } else {
                        let receiver = value(receiver)?;
                        if !self.receivers.contains(receiver.as_str()) {
                            return None;
                        }
                        receiver
                    };
                    let (handler, def, start) = match (handler, site.decorator) {
                        (Some(key), None) => {
                            let n = *args.get(key)?;
                            (text(s, n), self.handler(u, s, n)?, call)
                        }
                        (None, Some((deco, def))) => (attr(s, def, "name")?, def, deco),
                        _ => return None,
                    };
                    let path = self.path(s, path, &args, local)?;
                    if path.is_empty() {
                        return None;
                    }
                    let verbs = match methods {
                        Methods::WebSocket => vec!["WS".into()],
                        Methods::Fixed(list) => list.clone(),
                        Methods::SingleArgument(key) => vec![verb(string(s, *args.get(key)?)?)?],
                        Methods::ListArgument(key) => self.verbs(s, *args.get(key)?, outer)?,
                    };
                    let details = api::handler(u, s, start, None, def);
                    for method in verbs {
                        u.endpoints.push(Endpoint {
                            details: details.clone(),
                            registration: true,
                            receiver_file: rule.remote_receiver.then(|| hint.file.clone()),
                            protocol: (method == "WS").then_some("ws"),
                            receiver: receiver.clone(),
                            path: path.clone(),
                            method,
                            line,
                            handler: handler.into(),
                        });
                    }
                }
                Action::Router(prefix) => {
                    let name = text(s, site.assignment?);
                    if !ident(name) || u.routers.contains_key(name) || u.apps.contains(name) {
                        return None;
                    }
                    let base = self.path(s, prefix, &args, local)?;
                    u.routers
                        .insert(name.into(), Some(vec![Part::Literal(base)]));
                    u.review.routers.insert(name.into());
                }
                Action::Mount {
                    parent,
                    child,
                    prefix,
                } if site.decorator.is_none() => {
                    let parent = value(parent)?;
                    let child = value(child)?;
                    if !self.receivers.contains(parent.as_str()) || !child.split('.').all(ident) {
                        return None;
                    }
                    let base = self.path(s, prefix, &args, local)?;
                    u.mounts.push(router::Mount {
                        line,
                        parent,
                        child,
                        prefix: Some(vec![Part::Literal(base)]),
                        requirements: Default::default(),
                        hinted: true,
                    });
                }
                Action::Store(store) if site.decorator.is_none() => {
                    u.review.stores.push((line, store, hint.name.clone()));
                }
                Action::Workflow(key) if site.decorator.is_none() => {
                    let path = string(s, *args.get(key)?)?;
                    if !path.ends_with(".bpmn") && !path.ends_with(".dmn") {
                        return None;
                    }
                    u.review
                        .workflows
                        .push((line, path.to_owned(), hint.clone()));
                }
                Action::Command { receiver, name } if site.decorator.is_none() => {
                    let receiver = value(receiver)?;
                    if !self.subparsers.contains(receiver.as_str()) {
                        return None;
                    }
                    let command = string(s, *args.get(name)?)?;
                    if command.is_empty()
                        || command.len() >= 80
                        || !command
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_:".contains(&b))
                    {
                        return None;
                    }
                    u.review.commands.push((line, command.into()));
                }
                _ => return None,
            }
            Some(())
        };
        if apply().is_some() {
            *u.review.used.entry(hint.clone()).or_default() += 1;
        } else if hint.kind != super::Kind::Workflow {
            u.review.unresolved += 1;
        }
    }
}

struct Site<'t> {
    call: Node<'t>,
    assignment: Option<Node<'t>>,
    decorator: Option<(Node<'t>, Node<'t>)>,
}
impl<'t> Site<'t> {
    fn call(call: Node<'t>) -> Self {
        Self {
            call,
            assignment: None,
            decorator: None,
        }
    }
}

pub(super) fn collect(unit: &mut Unit, s: &str, root: Node, rules: &Rules) {
    let mut scope = Scope::default();
    let empty = Values::new();
    let mut assigned = BTreeSet::new();
    let references = rules
        .values()
        .any(|(_, r)| matches!(r.action, Action::Store(_) | Action::Workflow(_)));
    let mut remaining = 4096usize;
    for n in children(root) {
        if n.has_error() {
            continue;
        }
        if let Some(a) = assignment(n) {
            let (Some(left), Some(right)) = (
                a.child_by_field_name("left"),
                a.child_by_field_name("right"),
            ) else {
                continue;
            };
            let name = text(s, left);
            if !ident(name) {
                continue;
            }
            if !assigned.insert(name) || unit.imports.contains_key(name) {
                if unit.review.routers.remove(name) {
                    unit.routers.remove(name);
                }
                scope.shadowed.insert(name);
                scope.receivers.remove(name);
                scope.constants.remove(name);
                scope.subparsers.remove(name);
                scope.parsers.remove(name);
                scope.functions.remove(name);
                continue;
            }
            scope.constants.insert(name, right);
            let Some(callee) = attr(s, right, "function") else {
                continue;
            };
            if api::imported(unit, callee).as_deref() == Some("argparse.ArgumentParser") {
                scope.parsers.insert(name);
            }
            if let Some(parent) = callee.strip_suffix(".add_subparsers")
                && scope.parsers.contains(parent)
            {
                scope.subparsers.insert(name);
            }
            scope.invoke(
                unit,
                s,
                Site {
                    assignment: Some(left),
                    ..Site::call(right)
                },
                rules,
                &empty,
            );
            if unit.routers.contains_key(name) || unit.apps.contains(name) {
                scope.receivers.insert(name);
            }
        } else if n.kind() == "for_statement" {
            if !members(n).any(|stmt| {
                let Some(call) = stmt.named_child(0) else {
                    return false;
                };
                attr(s, call, "function").is_some_and(|name| {
                    rules.contains_key(name)
                        || name.rsplit_once('.').is_some_and(|(key, op)| {
                            scope.receivers.contains(key)
                                && matches!(
                                    op,
                                    "add_api_route"
                                        | "add_api_websocket_route"
                                        | "add_websocket_route"
                                )
                        })
                })
            }) {
                continue;
            }
            if remaining == 0 {
                unit.review.unresolved += 1;
                continue;
            }
            let expanded = router::loop_calls(s, n, &scope.constants, |call, args| {
                if remaining == 0 {
                    return;
                }
                remaining -= 1;
                scope.invoke(unit, s, Site::call(call), rules, args);
            });
            if expanded.is_none() {
                unit.review.unresolved += 1;
            }
        } else if n.kind() == "expression_statement" {
            if let Some(call) = n.named_child(0) {
                scope.invoke(unit, s, Site::call(call), rules, &empty);
            }
        } else {
            let def = n.child_by_field_name("definition").unwrap_or(n);
            let Some(name) = attr(s, def, "name") else {
                continue;
            };
            if !matches!(def.kind(), "function_definition" | "class_definition") {
                continue;
            }
            if unit.imports.contains_key(name) || !assigned.insert(name) {
                scope.shadowed.insert(name);
                scope.functions.remove(name);
                continue;
            }
            if def.kind() == "function_definition" {
                if references {
                    scope.references(unit, s, def, rules);
                }
                for deco in children(n).filter(|d| d.kind() == "decorator") {
                    let Some(call) = deco.named_child(0) else {
                        continue;
                    };
                    if let Some(func) = call.child_by_field_name("function")
                        && attr(s, func, "object").is_some_and(|v| unit.review.routers.contains(v))
                    {
                        unit.endpoint(s, deco, name, def);
                    }
                    scope.invoke(
                        unit,
                        s,
                        Site {
                            decorator: Some((deco, def)),
                            ..Site::call(call)
                        },
                        rules,
                        &empty,
                    );
                }
                scope.functions.insert(name, def);
            }
        }
    }
}
