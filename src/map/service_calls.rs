//! Extra, local HTTP contract evidence for the workspace. A route decorator
//! does not prove a mount, and a dynamic base URL does not identify a server.
use super::{
    classify::Role,
    model::Model,
    python::{Unit, argument, assignment, attr, children, literal, text},
    scan::Project,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use tree_sitter::Node;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Purpose {
    Authentication,
    Authorization,
    Mixed,
    Service,
}

#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contract {
    pub file: String,
    pub method: String,
    pub path: String,
    pub line: usize,
    pub symbol: String,
    pub inbound: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<Purpose>,
}

pub(super) fn scan(p: &Project, model: &mut Model) {
    model.workspace_role = p.config.workspace_role;
    model.contracts = contracts(p).cloned().collect();
}

pub(super) fn contracts(p: &Project) -> impl Iterator<Item = &Contract> {
    p.python
        .iter()
        .filter(|(file, _)| p.roles.get(*file) == Some(&Role::Source))
        .flat_map(|(_, u)| u.contracts.iter())
}

fn method(name: &str) -> bool {
    matches!(
        name,
        "GET" | "POST" | "PUT" | "DELETE" | "HEAD" | "PATCH" | "OPTIONS" | "TRACE"
    )
}

fn function(mut node: Node<'_>) -> Option<Node<'_>> {
    while let Some(p) = node.parent() {
        if p.kind() == "function_definition" {
            return Some(p);
        }
        node = p;
    }
    None
}

// Only walk backwards within the same lexical scope. Do not execute code or
// choose a branch when there are alternative definitions of the URL.
fn binding<'a>(s: &str, mut node: Node<'a>, name: &str) -> Option<Node<'a>> {
    let mut budget = 64;
    while let Some(parent) = node.parent() {
        if matches!(parent.kind(), "block" | "module") {
            let mut cursor = node;
            while let Some(prev) = cursor.prev_named_sibling() {
                if budget == 0 {
                    return None;
                }
                budget -= 1;
                if let Some(a) = assignment(prev) {
                    if attr(s, a, "left") == Some(name) {
                        return a.child_by_field_name("right");
                    }
                } else if matches!(
                    prev.kind(),
                    "if_statement"
                        | "try_statement"
                        | "for_statement"
                        | "while_statement"
                        | "match_statement"
                        | "with_statement"
                ) && text(s, prev).contains(name)
                {
                    return None;
                }
                cursor = prev;
            }
        }
        if matches!(
            parent.kind(),
            "function_definition" | "class_definition" | "lambda"
        ) {
            break;
        }
        node = parent;
    }
    None
}

fn pattern(s: &str, n: Node, depth: u8) -> Option<String> {
    if depth > 16 || n.byte_range().len() > 2048 {
        return None;
    }
    match n.kind() {
        "string" => {
            let mut value = String::new();
            for part in children(n) {
                match part.kind() {
                    "string_start" | "string_end" => (),
                    "string_content" => value.push_str(text(s, part)),
                    "interpolation" => value.push('*'),
                    _ => return None,
                }
            }
            Some(value)
        }
        "binary_operator" if attr(s, n, "operator") == Some("+") => {
            let a = pattern(s, n.child_by_field_name("left")?, depth + 1)?;
            let b = pattern(s, n.child_by_field_name("right")?, depth + 1)?;
            Some(a + &b)
        }
        "parenthesized_expression" => pattern(s, n.named_child(0)?, depth + 1),
        "identifier" | "attribute" | "subscript" => Some("*".into()),
        _ => None,
    }
}

fn clean_path(raw: &str) -> Option<String> {
    let raw = raw.split(['?', '#']).next()?;
    let tail = if let Some(rest) = raw
        .strip_prefix("https://")
        .or_else(|| raw.strip_prefix("http://"))
    {
        let (host, path) = rest.split_once('/')?;
        // Never reinterpret a literal third-party origin as a workspace peer.
        if host != "*"
            && !host
                .strip_prefix("*:")
                .is_some_and(|p| p == "*" || p.parse::<u16>().is_ok())
        {
            return None;
        }
        path
    } else {
        raw.strip_prefix("*/").or_else(|| raw.strip_prefix('/'))?
    };
    let path = tail.trim_end_matches('/');
    if path.is_empty()
        || path.len() > 320
        || !path.split('/').all(|segment| {
            segment == "*"
                || (!segment.is_empty()
                    && segment.len() <= 72
                    && !matches!(segment, "." | "..")
                    && segment
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b)))
        })
    {
        return None;
    }
    Some(format!("/{path}"))
}

fn purpose(s: &str, body: Node) -> Option<Purpose> {
    // Limit the evidence to identifiers in this function. Ignore comments,
    // messages, credential strings, unrelated methods and module imports.
    let mut identity = false;
    let mut policy = false;
    let mut stack = vec![body];
    for _ in 0..1800 {
        let Some(n) = stack.pop() else { break };
        if n.kind() == "identifier" {
            let name = text(s, n).to_ascii_lowercase();
            identity |= matches!(
                name.as_str(),
                "verify_password"
                    | "authenticate"
                    | "validate_token"
                    | "verify_token"
                    | "sign_in"
                    | "login_user"
                    | "check_password"
            );
            policy |= name.split('_').any(|w| {
                matches!(
                    w,
                    "role"
                        | "roles"
                        | "permission"
                        | "permissions"
                        | "privilege"
                        | "privileges"
                        | "grants"
                        | "entitlements"
                        | "rbac"
                        | "acl"
                        | "authorize"
                        | "authorization"
                )
            }) || matches!(
                name.as_str(),
                "haspermission"
                    | "hasrole"
                    | "checkpermission"
                    | "requirerole"
                    | "userroles"
                    | "getroles"
                    | "getpermissions"
            );
        } else if !matches!(n.kind(), "string" | "comment")
            && (n == body || n.kind() != "function_definition")
        {
            stack.extend(children(n).take(512));
        }
    }
    match (identity, policy) {
        (true, true) => Some(Purpose::Mixed),
        (true, false) => Some(Purpose::Authentication),
        (false, true) => Some(Purpose::Authorization),
        _ => None,
    }
}

// A local join key for calls using the same symbolic authority. Neither
// the expression nor the evaluated configuration is copied to the snapshot.
fn origin(s: &str, n: Node) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut stack = vec![n];
    while let Some(node) = stack.pop() {
        if matches!(node.kind(), "attribute" | "identifier") {
            let v = text(s, node);
            // A zero-argument settings accessor is also a stable symbolic
            // reference. Reject arguments, arbitrary expressions and values.
            if !v
                .split('.')
                .all(|part| super::native::ident(part.strip_suffix("()").unwrap_or(part)))
            {
                return None;
            }
            return Some(format!("{:x}", Sha256::digest(v.as_bytes()))[..24].to_owned());
        }
        let mut nested = children(node).collect::<Vec<_>>();
        nested.reverse();
        stack.extend(nested);
    }
    None
}

pub(super) fn extract(file: &str, s: &str, root: Node, u: &Unit) -> Vec<Contract> {
    let mut facts = BTreeSet::new();
    let imports = |names: &[&str]| {
        u.imports
            .values()
            .any(|(m, _)| names.contains(&m.split('.').next().unwrap_or("")))
    };
    let caller = imports(&["requests", "httpx", "aiohttp", "urllib3"]);
    let server = s.contains(".route")
        && (imports(&[
            "flask",
            "quart",
            "sanic",
            "starlette",
            "fastapi",
            "bottle",
            "aiohttp",
        ]) || !u.apps.is_empty()
            || !u.routers.is_empty());
    if !caller && !server {
        return vec![];
    }
    let mut stack = vec![root];
    let mut purposes = std::collections::BTreeMap::new();
    while let Some(n) = stack.pop() {
        stack.extend(children(n));
        if n.kind() != "call" || n.has_error() {
            continue;
        }
        let Some(function_node) = n.child_by_field_name("function") else {
            continue;
        };
        let Some(verb) = attr(s, function_node, "attribute") else {
            continue;
        };
        let Some(receiver) = attr(s, function_node, "object") else {
            continue;
        };
        let first = || children(n.child_by_field_name("arguments")?).next();
        let inbound = verb == "route";
        let mut authority = None;
        let (path, methods, scope) =
            if inbound && server && n.parent().is_some_and(|p| p.kind() == "decorator") {
                let Some(scope) = n
                    .parent()
                    .and_then(|d| d.parent())
                    .and_then(|d| d.child_by_field_name("definition"))
                else {
                    continue;
                };
                let Some(raw) = argument(s, n, "rule")
                    .or_else(|| argument(s, n, "path"))
                    .or_else(first)
                    .and_then(|v| literal(s, v))
                else {
                    continue;
                };
                let Some(path) = clean_path(raw) else {
                    continue;
                };
                let Some(list) = argument(s, n, "methods")
                    .filter(|v| matches!(v.kind(), "list" | "tuple" | "set"))
                else {
                    continue;
                };
                let methods = children(list)
                    .take(16)
                    .filter_map(|m| super::native::quoted(text(s, m)))
                    .map(str::to_ascii_uppercase)
                    .filter(|m| method(m))
                    .collect();
                (path, methods, scope)
            } else if caller && method(&verb.to_ascii_uppercase()) {
                let name = receiver.to_ascii_lowercase();
                if !(name.contains("client")
                    || name.ends_with("session")
                    || matches!(name.as_str(), "requests" | "httpx" | "aiohttp")
                    || u.imports.get(receiver).is_some_and(|(m, _)| {
                        matches!(m.as_str(), "requests" | "httpx" | "aiohttp")
                    }))
                {
                    continue;
                }
                let Some(mut arg) = argument(s, n, "url").or_else(first) else {
                    continue;
                };
                let indirect = arg.kind() == "identifier";
                if indirect {
                    let Some(value) = binding(s, n, text(s, arg)) else {
                        continue;
                    };
                    arg = value;
                }
                let Some(raw) = pattern(s, arg, 0) else {
                    continue;
                };
                if !indirect && raw.starts_with('/') && !raw.contains('*') {
                    continue;
                }
                let Some(path) = clean_path(&raw) else {
                    continue;
                };
                let Some(scope) = function(n) else { continue };
                if ["http://", "https://", "*/"]
                    .iter()
                    .any(|prefix| raw.starts_with(prefix))
                {
                    authority = origin(s, arg);
                }
                (path, vec![verb.to_ascii_uppercase()], scope)
            } else {
                continue;
            };
        let Some(symbol) = attr(s, scope, "name") else {
            continue;
        };
        let purpose = *purposes
            .entry(scope.start_byte())
            .or_insert_with(|| purpose(s, scope));
        for method in methods {
            facts.insert(Contract {
                file: file.to_owned(),
                symbol: symbol.to_owned(),
                method,
                path: path.clone(),
                line: n.start_position().row + 1,
                inbound,
                origin: authority.clone(),
                purpose,
            });
        }
    }
    facts.into_iter().collect()
}
