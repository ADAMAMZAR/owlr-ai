//! Compile only a single unconditional delegation. Parameter positions come
//! from the current syntax tree. Nothing from a function body is persisted.
use super::{Hint, Kind, source};
use crate::map::{
    api,
    native::{ident, python_target, quoted},
    python::{Unit, argument, assignment, attr, children, members, text},
    router,
    scan::Project,
    stores,
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

#[derive(Clone)]
pub(crate) enum Methods {
    WebSocket,
    Fixed(Vec<String>),
    SingleArgument(String),
    ListArgument(String),
}

#[derive(Clone)]
pub(crate) enum Action {
    Route {
        receiver: String,
        path: router::Prefix,
        methods: Methods,
        handler: Option<String>,
    },
    Mount {
        parent: String,
        child: String,
        prefix: router::Prefix,
    },
    Router(router::Prefix),
    Store(&'static str),
    Workflow(String),
    Command {
        receiver: String,
        name: String,
    },
}

#[derive(Clone)]
pub(crate) struct Rule {
    pub params: Vec<String>,
    pub action: Action,
    pub line: usize,
    pub remote_receiver: bool,
    pub indirect: bool,
}

impl Action {
    fn kind(&self) -> Kind {
        match self {
            Self::Route {
                methods: Methods::WebSocket,
                ..
            } => Kind::Websocket,
            Self::Route { .. } => Kind::Http,
            Self::Mount { .. } => Kind::Mount,
            Self::Router(_) => Kind::Router,
            Self::Store(_) => Kind::Store,
            Self::Workflow(_) => Kind::Workflow,
            Self::Command { .. } => Kind::Command,
        }
    }
}

pub(crate) type Rules = BTreeMap<String, (Hint, Rule)>;

pub(super) fn arg<'a>(s: &str, call: Node<'a>, key: &str, pos: usize) -> Option<Node<'a>> {
    argument(s, call, key).or_else(|| {
        children(call.child_by_field_name("arguments")?)
            .nth(pos)
            .filter(|n| n.kind() != "keyword_argument")
    })
}

pub(super) fn string<'a>(s: &'a str, n: Node) -> Option<&'a str> {
    let raw = text(s, n);
    quoted(raw).filter(|v| n.kind() == "string" && raw.len() == v.len() + 2 && v.len() <= 1024)
}

pub(super) fn items(list: Node<'_>) -> Option<Vec<Node<'_>>> {
    if !matches!(list.kind(), "tuple" | "list" | "set")
        || !(1..=16).contains(&list.named_child_count())
    {
        return None;
    }
    Some(children(list).collect())
}

fn methods(
    s: &str,
    call: Node,
    params: &[String],
    aliases: &BTreeMap<&str, Node>,
) -> Option<Methods> {
    let list = argument(s, call, "methods")?;
    let parameter = |n| {
        let key = text(s, n);
        let key = aliases.get(key).map(|v| text(s, *v)).unwrap_or(key);
        params.iter().find(|p| *p == key).cloned()
    };
    if let Some(key) = parameter(list) {
        return Some(Methods::ListArgument(key));
    }
    let entries = items(list)?;
    if let [item] = entries.as_slice()
        && let Some(key) = parameter(*item)
    {
        return Some(Methods::SingleArgument(key));
    }
    let verbs = entries
        .into_iter()
        .map(|n| verb(string(s, n)?))
        .collect::<Option<_>>()?;
    Some(Methods::Fixed(verbs))
}

pub(super) fn verb(s: &str) -> Option<String> {
    let v = s.to_ascii_uppercase();
    matches!(
        v.as_str(),
        "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS" | "TRACE" | "CONNECT"
    )
    .then_some(v)
}

fn rule(unit: &Unit, s: &str, def: Node) -> Option<Rule> {
    if def.has_error() || def.child(0)?.kind() != "def" {
        return None;
    }
    let mut body = members(def).peekable();
    if body.peek()?.named_child(0)?.kind() == "string" {
        body.next();
    }
    // Only immutable local aliases and literal path composition can precede
    // the delegation. No branching, object reads, mutation or arbitrary calls.
    let mut stmt = body.next()?;
    let mut aliases = BTreeMap::new();
    let mut returned = false;
    while body.peek().is_some() {
        let a = assignment(stmt)?;
        let key = attr(s, a, "left").filter(|v| ident(v) && v.len() <= 64)?;
        let rhs = a.child_by_field_name("right")?;
        if unit.imports.contains_key(key) || aliases.contains_key(key) || aliases.len() >= 6 {
            return None;
        }
        stmt = body.next()?;
        if rhs.kind() == "call"
            && stmt.kind() == "return_statement"
            && text(s, stmt.named_child(0)?) == key
            && body.peek().is_none()
        {
            returned = true;
            stmt = a;
            break;
        }
        aliases.insert(key, rhs);
    }
    let returns = returned || stmt.kind() == "return_statement";
    let call = if returned {
        stmt.child_by_field_name("right")?
    } else {
        stmt.named_child(0)?
    };
    if body.next().is_some()
        || (!returns && stmt.kind() != "expression_statement")
        || call.kind() != "call"
        || call.byte_range().len() > 4096
    {
        return None;
    }
    let func = call.child_by_field_name("function")?;
    let name = text(s, func);
    let params = children(def.child_by_field_name("parameters")?)
        .map(|p| {
            let key = match p.kind() {
                "identifier" => text(s, p),
                "typed_parameter" => text(s, p.named_child(0)?),
                _ => return None,
            };
            (ident(key) && key.len() <= 64).then(|| key.to_owned())
        })
        .collect::<Option<Vec<_>>>()?;
    if params.len() > 16 || params.iter().collect::<BTreeSet<_>>().len() != params.len() {
        return None;
    }
    let parameter = |key: &str| params.iter().any(|p| p == key);
    for (name, value) in &aliases {
        if parameter(name)
            || router::parts(s, *value)?
                .iter()
                .any(|p| matches!(p, router::Part::Symbol(key) if !parameter(key)))
        {
            return None;
        }
    }
    let alias = |key| aliases.get(key).map(|v| text(s, *v)).unwrap_or(key);
    let slot = |key, pos| {
        let value = alias(text(s, arg(s, call, key, pos)?));
        params.iter().find(|p| *p == value).cloned()
    };
    let args = call.child_by_field_name("arguments")?;
    let base = name.split('.').next()?;
    if children(args).any(|n| matches!(n.kind(), "dictionary_splat" | "list_splat"))
        || (unit.imports.contains_key(base)
            && (params.iter().any(|key| key == base)
                || unit.review.import_lines.get(base) == Some(&0)))
    {
        return None;
    }
    if aliases.contains_key(base) {
        return None;
    }
    let expand = |parts: router::Prefix| {
        let mut out = Vec::new();
        for part in parts {
            if let router::Part::Symbol(ref key) = part
                && let Some(n) = aliases.get(key.as_str())
            {
                out.extend(router::parts(s, *n)?);
            } else {
                out.push(part);
            }
            if out.len() > 24 {
                return None;
            }
        }
        Some(out)
    };
    let prefix = || expand(router::prefix(s, call, &Default::default())?);
    let action = if let Some(store) = stores::constructor(unit, name).filter(|_| returns) {
        Action::Store(store)
    } else if returns && api::imported(unit, name).as_deref() == Some("fastapi.APIRouter") {
        Action::Router(prefix()?)
    } else {
        let receiver = attr(s, func, "object").filter(|v| ident(v))?.to_owned();
        let op = attr(s, func, "attribute")?;
        match op {
            "include_router" => Action::Mount {
                parent: receiver,
                child: slot("router", 0)?,
                prefix: prefix()?,
            },
            "add_parser" => Action::Command {
                receiver,
                name: slot("name", 0)?,
            },
            _ if matches!(
                op,
                "add_api_route" | "add_api_websocket_route" | "add_websocket_route"
            ) || (returns
                && (verb(op).is_some() || matches!(op, "websocket" | "api_route"))) =>
            {
                let handler = if op.starts_with("add_") {
                    Some(slot("endpoint", 1)?)
                } else {
                    None
                };
                let methods = match op {
                    "websocket" | "add_websocket_route" | "add_api_websocket_route" => {
                        Methods::WebSocket
                    }
                    "add_api_route" | "api_route" => methods(s, call, &params, &aliases)?,
                    _ => Methods::Fixed(vec![verb(op)?]),
                };
                let path = expand(router::parts(s, arg(s, call, "path", 0)?)?)?;
                Action::Route {
                    receiver,
                    path,
                    methods,
                    handler,
                }
            }
            // Only a reference to an actual local BPMN/DMN document can
            // qualify this otherwise ambiguous single-argument delegation.
            _ if args.named_child_count() == 1 => {
                let value = args.named_child(0)?;
                let key = alias(text(s, value.child_by_field_name("value").unwrap_or(value)));
                Action::Workflow(params.iter().find(|p| *p == key)?.clone())
            }
            _ => return None,
        }
    };
    Some(Rule {
        params,
        action,
        line: def.start_position().row + 1,
        remote_receiver: false,
        indirect: returned || !aliases.is_empty(),
    })
}

pub(super) fn definitions(unit: &Unit, s: &str, root: Node) -> BTreeMap<String, Rule> {
    let mut defs = BTreeMap::new();
    let mut seen = BTreeSet::new();
    for n in children(root) {
        let name = attr(s, n, "name")
            .or_else(|| attr(s, assignment(n)?, "left"))
            .or_else(|| attr(s, n.child_by_field_name("definition")?, "name"));
        let Some(name) = name.filter(|id| ident(id)) else {
            continue;
        };
        if !seen.insert(name) || unit.imports.contains_key(name) {
            defs.remove(name);
        } else if n.kind() == "function_definition"
            && let Some(rule) = rule(unit, s, n)
        {
            defs.insert(name.into(), rule);
        }
    }
    defs
}

pub(super) fn resolve(p: &Project, file: &str, setup: bool) -> Rules {
    let unit = &p.python[file];
    let mut rules = Rules::new();
    let mut add = |from: &str, alias: &str, member: &str| {
        let Some(owner) = p.python.get(from) else {
            return;
        };
        if !source(p, from) || p.owner(from) != p.owner(file) {
            return;
        }
        for (name, rule) in owner.review.definitions.range(member.to_owned()..) {
            if !member.is_empty() && member != name {
                break;
            }
            let key = if alias.is_empty() {
                name.clone()
            } else if member.is_empty() {
                format!("{alias}.{name}")
            } else {
                alias.into()
            };
            let kind = rule.action.kind();
            if kind == Kind::Workflow
                && !p.texts[file].contains(".bpmn")
                && !p.texts[file].contains(".dmn")
            {
                continue;
            }
            let hint = Hint {
                kind,
                name: name.clone(),
                file: from.into(),
            };
            if hint.valid() && (setup || p.config.registrations.contains(&hint)) {
                let mut rule = rule.clone();
                if from != file {
                    let parts = match &mut rule.action {
                        Action::Route { path, .. } => Some(path),
                        Action::Router(prefix) | Action::Mount { prefix, .. } => Some(prefix),
                        _ => None,
                    };
                    for part in parts.into_iter().flatten() {
                        if let router::Part::Symbol(key) = part
                            && !rule.params.contains(key)
                            && let Some(prefix) = owner.bindings.literal(key)
                        {
                            *part = router::Part::Literal(prefix.to_owned());
                        }
                    }
                }
                if from != file
                    && let Action::Route { receiver, .. } = &rule.action
                    && !rule.params.contains(receiver)
                {
                    // Resolve a global router where the helper was defined.
                    // Never substitute a same-named router at the call site.
                    if !(owner.apps.contains(receiver) || owner.routers.contains_key(receiver))
                        || owner.review.routers.contains(receiver)
                    {
                        continue;
                    }
                    rule.remote_receiver = true;
                }
                rules.insert(key, (hint, rule));
            }
        }
    };
    add(file, "", "");
    for (alias, (module, member)) in &unit.imports {
        if let Some(path) = python_target(p, file, module) {
            add(&path, alias, member);
        }
        // "from . import helpers" binds a module, not a local function.
        if !member.is_empty() {
            let sep = if module.ends_with('.') { "" } else { "." };
            if let Some(path) = python_target(p, file, &format!("{module}{sep}{member}")) {
                add(&path, alias, "");
            }
        }
    }
    rules
}
