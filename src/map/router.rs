//! Static FastAPI mount facts. Keep the syntax tree local to the parsed file.
use super::{
    api_access::{self, Requirements},
    native::{ident, python_target, quoted},
    python::{Unit, argument, assignment, attr, children, members, text},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

#[derive(Clone)]
pub(super) enum Part {
    Literal(String),
    Symbol(String),
}

pub(super) type Prefix = Vec<Part>;
type Arguments<'t> = BTreeMap<String, Node<'t>>;

#[derive(Default)]
pub(super) struct Bindings {
    constants: BTreeMap<String, Prefix>,
    repeated: BTreeSet<String>,
}

impl Bindings {
    pub(super) fn literal(&self, name: &str) -> Option<&str> {
        let [Part::Literal(value)] = self.constants.get(name)?.as_slice() else {
            return None;
        };
        (!self.repeated.contains(name)).then_some(value)
    }
}

pub(super) struct Mount {
    pub line: usize,
    pub hinted: bool,
    pub parent: String,
    pub child: String,
    pub prefix: Option<Prefix>,
    pub requirements: Requirements,
}

fn dotted(s: &str) -> bool {
    s.len() <= 180 && s.split('.').all(ident)
}

fn value<'t>(s: &str, node: Node<'t>, args: &Arguments<'t>) -> Node<'t> {
    args.get(text(s, node)).copied().unwrap_or(node)
}

fn expression<'t>(
    s: &str,
    n: Node<'t>,
    args: &Arguments<'t>,
    out: &mut Prefix,
    depth: usize,
) -> Option<()> {
    if depth > 12 || out.len() >= 24 || n.has_error() || n.byte_range().len() > 1024 {
        return None;
    }
    let n = value(s, n, args);
    let raw = text(s, n);
    if let Some(path) = quoted(raw).filter(|v| {
        n.kind() == "string"
            && raw.len() == v.len() + 2
            && !v.contains(['{', '}'])
            && (v.starts_with('/')
                || v.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c)))
    }) {
        out.push(Part::Literal(path.into()));
    } else if matches!(n.kind(), "identifier" | "attribute") && dotted(text(s, n)) {
        out.push(Part::Symbol(text(s, n).into()));
    } else if n.kind() == "binary_operator" && attr(s, n, "operator") == Some("+") {
        for key in ["left", "right"] {
            expression(s, n.child_by_field_name(key)?, args, out, depth + 1)?;
        }
    } else if n.kind() == "string" && text(s, n).starts_with(['f', 'F']) {
        for part in children(n) {
            match part.kind() {
                "string_start" | "string_end" => {}
                "string_content" if !text(s, part).contains(['\\', '{', '}']) => {
                    out.push(Part::Literal(text(s, part).into()))
                }
                "interpolation" if part.named_child_count() == 1 => {
                    let child = part.child_by_field_name("expression")?;
                    if text(s, part) != format!("{{{}}}", text(s, child)) {
                        return None;
                    }
                    expression(s, child, args, out, depth + 1)?;
                }
                _ => return None,
            }
        }
    } else {
        return None;
    }
    Some(())
}

pub(super) fn parts(s: &str, node: Node) -> Option<Prefix> {
    if let Some(value) = super::python::literal(s, node) {
        return Some(vec![Part::Literal(value.into())]);
    }
    let mut parts = Vec::new();
    expression(s, node, &Arguments::new(), &mut parts, 0)?;
    Some(parts)
}

pub(super) fn prefix<'t>(s: &str, call: Node<'t>, args: &Arguments<'t>) -> Option<Prefix> {
    if children(call.child_by_field_name("arguments")?).any(|a| a.kind() == "dictionary_splat") {
        return None;
    }
    let mut out = vec![];
    if let Some(node) = argument(s, call, "prefix") {
        expression(s, node, args, &mut out, 0)?;
    }
    Some(out)
}

pub(super) fn bind(unit: &mut Unit, s: &str, a: Node) -> Option<()> {
    let name = attr(s, a, "left").filter(|v| ident(v))?;
    let bindings = &mut unit.bindings;
    if bindings.constants.remove(name).is_some() || unit.imports.contains_key(name) {
        bindings.repeated.insert(name.into());
    }
    let mut parts = vec![];
    expression(
        s,
        a.child_by_field_name("right")?,
        &Arguments::new(),
        &mut parts,
        0,
    )?;
    bindings.constants.insert(name.into(), parts);
    Some(())
}

fn substitute(s: &str, name: &str, args: &Arguments) -> Option<String> {
    let (base, suffix) = name.split_once('.').unwrap_or((name, ""));
    let Some(arg) = args.get(base) else {
        return Some(name.into());
    };
    let v = text(s, *arg);
    if !dotted(v) {
        return None;
    }
    Some(if suffix.is_empty() {
        v.into()
    } else {
        format!("{v}.{suffix}")
    })
}

// A registration can be hidden behind a local, explicitly invoked helper.
// Only substitute simple arguments into unconditional include_router calls.
fn mount<'t>(unit: &Unit, s: &str, call: Node<'t>, args: &Arguments<'t>) -> Option<Mount> {
    let func = call.child_by_field_name("function")?;
    if attr(s, func, "attribute")? != "include_router" || call.has_error() {
        return None;
    }
    let parent = text(s, value(s, func.child_by_field_name("object")?, args));
    let child = argument(s, call, "router")
        .or_else(|| children(call.child_by_field_name("arguments")?).next())?;
    let child = substitute(s, text(s, child), args)?;
    if !ident(parent) || !dotted(&child) {
        return None;
    }
    let mut requirements = api_access::requirements(unit, s, argument(s, call, "dependencies"));
    if !args.is_empty() {
        for names in [&mut requirements.security, &mut requirements.dependencies] {
            *names = names
                .iter()
                .filter_map(|name| substitute(s, name, args))
                .collect();
        }
    }
    Some(Mount {
        line: call.start_position().row + 1,
        hinted: false,
        parent: parent.into(),
        child,
        prefix: prefix(s, call, args),
        requirements,
    })
}

fn call_of(n: Node<'_>) -> Option<Node<'_>> {
    let call = n.named_child(0)?;
    (n.kind() == "expression_statement" && call.kind() == "call" && !call.has_error())
        .then_some(call)
}

fn substitutions<'t>(s: &str, def: Node<'t>, call: Node<'t>) -> Option<Arguments<'t>> {
    let params: Vec<_> = children(def.child_by_field_name("parameters")?)
        .map(|p| attr(s, p, "name").unwrap_or_else(|| text(s, p)))
        .collect();
    if params.len() > 16 || !params.iter().all(|p| ident(p)) {
        return None;
    }
    let mut args = Arguments::new();
    for (i, arg) in children(call.child_by_field_name("arguments")?).enumerate() {
        let (key, node) = if arg.kind() == "keyword_argument" {
            (attr(s, arg, "name")?, arg.child_by_field_name("value")?)
        } else {
            (*params.get(i)?, arg)
        };
        if !params.contains(&key) || args.insert(key.into(), node).is_some() {
            return None;
        }
    }
    (args.len() == params.len()).then_some(args)
}

pub(super) fn loop_calls<'t>(
    s: &str,
    n: Node<'t>,
    lists: &BTreeMap<&str, Node<'t>>,
    mut visit: impl FnMut(Node<'t>, &Arguments<'t>),
) -> Option<()> {
    let left = n.child_by_field_name("left")?;
    let names = match left.kind() {
        "identifier" => vec![text(s, left)],
        "pattern_list" | "tuple_pattern" => children(left).map(|p| text(s, p)).collect(),
        _ => return None,
    };
    if names.len() > 4 || !names.iter().all(|p| ident(p)) {
        return None;
    }
    let mut list = n.child_by_field_name("right")?;
    let pairs = list.kind() == "call";
    if pairs {
        let func = list.child_by_field_name("function")?;
        if names.len() != 2
            || attr(s, func, "attribute")? != "items"
            || list.child_by_field_name("arguments")?.named_child_count() != 0
        {
            return None;
        }
        list = func.child_by_field_name("object")?;
    }
    if list.kind() == "identifier" {
        list = *lists.get(text(s, list))?;
    }
    if list.named_child_count() > 512 {
        return None;
    }
    if pairs {
        // Validate the whole mapping before emitting any entry. An unpack
        // or a repeated key could replace an earlier callback at runtime.
        let mut keys = BTreeSet::new();
        if list.kind() != "dictionary"
            || !children(list).all(|item| {
                item.kind() == "pair"
                    && item
                        .child_by_field_name("key")
                        .and_then(|k| super::python::literal(s, k))
                        .is_some_and(|key| keys.insert(key))
            })
        {
            return None;
        }
    } else if !matches!(list.kind(), "list" | "tuple") {
        return None;
    }
    let calls = members(n).map(call_of).collect::<Option<Vec<_>>>()?;
    if calls.len() > 8 {
        return None;
    }
    for item in children(list) {
        let values = if names.len() == 1 {
            vec![item]
        } else if pairs {
            vec![
                item.child_by_field_name("key")?,
                item.child_by_field_name("value")?,
            ]
        } else if matches!(item.kind(), "list" | "tuple") {
            children(item).collect()
        } else {
            continue;
        };
        if values.len() != names.len() {
            continue;
        }
        let args = names.iter().map(|n| n.to_string()).zip(values).collect();
        for call in &calls {
            visit(*call, &args);
        }
    }
    Some(())
}

// A local factory must be called, build a single application and return it
// directly. Do not mix a conditional local registration with module bindings.
pub(super) fn factory(unit: &mut Unit, s: &str, name: &str, def: Node, call: Node) -> Option<()> {
    if def.has_error() || def.child(0)?.kind() != "def" || !substitutions(s, def, call)?.is_empty()
    {
        return None;
    }
    let mut body = members(def).peekable();
    if body.peek()?.named_child(0)?.kind() == "string" {
        body.next();
    }
    let a = assignment(body.next()?)?;
    let local = attr(s, a, "left").filter(|s| ident(s))?;
    let constructor = a.child_by_field_name("right")?;
    let mut includes = Vec::new();
    while let Some(stmt) = body.next() {
        if stmt.kind() == "return_statement"
            && body.peek().is_none()
            && text(s, stmt.named_child(0)?) == local
        {
            unit.router(name, s, constructor)?;
            unit.mounts.extend(includes);
            return Some(());
        }
        let mut m = mount(unit, s, call_of(stmt)?, &Arguments::new())?;
        if m.parent != local || m.child.split('.').next()? == local {
            return None;
        }
        m.parent = name.into();
        m.line = call.start_position().row + 1;
        includes.push(m);
    }
    None
}

pub(super) fn collect(unit: &mut Unit, s: &str, root: Node) {
    if !s.contains("include_router") {
        return;
    }
    let mut lists = BTreeMap::new();
    let mut helpers = BTreeMap::new();
    let empty = Arguments::new();
    for n in children(root).filter(|n| !n.has_error()) {
        if let Some(a) = assignment(n) {
            if let (Some(key), Some(right)) = (attr(s, a, "left"), a.child_by_field_name("right")) {
                lists.insert(key, right);
            }
        } else if n.kind() == "for_statement" {
            loop_calls(s, n, &lists, |call, args| {
                if let Some(m) = mount(unit, s, call, args) {
                    unit.mounts.push(m);
                }
            });
        } else if n.kind() == "function_definition"
            && let Some(key) = attr(s, n, "name")
        {
            helpers.insert(key, n);
        } else if let Some(call) = call_of(n) {
            if let Some(m) = mount(unit, s, call, &empty) {
                unit.mounts.push(m);
            } else if let Some(def) = attr(s, call, "function").and_then(|f| helpers.get(f))
                && let Some(args) = substitutions(s, *def, call)
                && members(*def).all(|n| call_of(n).is_some())
            {
                for inner in members(*def).filter_map(call_of) {
                    if let Some(mut m) = mount(unit, s, inner, &args) {
                        m.line = call.start_position().row + 1;
                        unit.mounts.push(m);
                    }
                }
            }
        }
    }
}

fn import(unit: &Unit, name: &str) -> Option<(String, String)> {
    let mut parts = name.split('.');
    let (module, item) = unit.imports.get(parts.next()?)?;
    let mut path = module.clone();
    let mut tail: Vec<_> = parts.collect();
    if !item.is_empty() {
        tail.insert(0, item);
    }
    let last = tail.pop()?.to_string();
    for member in tail {
        if !path.ends_with('.') {
            path.push('.');
        }
        path.push_str(member);
    }
    Some((path, last))
}

pub(super) fn module(unit: &Unit, name: &str) -> Option<String> {
    import(unit, name).map(|(path, _)| path)
}

// Follow explicit re-exports and simple aliases. No wildcard imports or guesses
// based on the nearest file with the same basename.
pub(super) fn symbol(p: &Project, file: &str, name: &str) -> Option<(String, String)> {
    let (file, id, hinted) = binding(p, file, name)?;
    (!hinted).then_some((file, id))
}

pub(super) fn binding(p: &Project, file: &str, name: &str) -> Option<(String, String, bool)> {
    let (mut file, mut name) = (file.to_string(), name.to_string());
    let mut hinted = false;
    for _ in 0..12 {
        let u = p.python.get(&file)?;
        let base = name.split('.').next()?;
        if u.bindings.repeated.contains(base) {
            return None;
        }
        if let Some((path, last)) = import(u, &name) {
            file = python_target(p, &file, &path).or_else(|| {
                hinted = true;
                p.config.api.target(p, &file, &path)
            })?;
            name = last;
        } else if !ident(&name) {
            return None;
        } else if let Some([Part::Symbol(alias)]) =
            u.bindings.constants.get(&name).map(Vec::as_slice)
        {
            name = alias.clone();
        } else {
            return Some((file, name, hinted));
        }
    }
    None
}

pub(super) fn resolve(p: &Project, file: &str, parts: &[Part]) -> Option<String> {
    fn append(
        p: &Project,
        file: &str,
        parts: &[Part],
        result: &mut String,
        remaining: &mut usize,
    ) -> Option<()> {
        for part in parts {
            *remaining = remaining.checked_sub(1)?;
            match part {
                Part::Literal(s) => result.push_str(s),
                Part::Symbol(name) => {
                    let (file, id) = symbol(p, file, name)?;
                    let value = p.python.get(&file)?.bindings.constants.get(&id)?;
                    append(p, &file, value, result, remaining)?;
                }
            }
            if result.len() > 1024 {
                return None;
            }
        }
        Some(())
    }
    let mut out = String::new();
    append(p, file, parts, &mut out, &mut 32)?;
    (out.is_empty() || (out.starts_with('/') && !out.contains(['?', '#', '\r', '\n', '{', '}'])))
        .then_some(out)
}
