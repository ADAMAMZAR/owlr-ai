//! Shared, per-file Python facts. The syntax tree is dropped after extraction.
use super::{
    documents::{Access, Document},
    native::{ident, python_target, quoted},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::{Node, Parser};

pub(super) fn children(n: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    (0..n.named_child_count())
        .filter_map(move |i| n.named_child(i))
        .filter(|n| n.kind() != "comment")
}

pub(super) fn text<'a>(s: &'a str, n: Node) -> &'a str {
    &s[n.byte_range()]
}
pub(super) fn attr<'a>(s: &'a str, n: Node, name: &str) -> Option<&'a str> {
    Some(text(s, n.child_by_field_name(name)?))
}
pub(super) fn members(n: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    n.child_by_field_name("body").into_iter().flat_map(children)
}
pub(super) fn assignment(n: Node<'_>) -> Option<Node<'_>> {
    let a = if n.kind() == "expression_statement" {
        n.named_child(0)?
    } else {
        n
    };
    (a.kind() == "assignment" && !a.has_error()).then_some(a)
}
pub(super) fn argument<'t>(s: &str, node: Node<'t>, key: &str) -> Option<Node<'t>> {
    children(node.child_by_field_name("arguments")?)
        .find(|n| n.kind() == "keyword_argument" && attr(s, *n, "name") == Some(key))?
        .child_by_field_name("value")
}

#[derive(Default)]
pub(super) struct Unit {
    pub contracts: Vec<super::service_calls::Contract>,
    pub review: super::registrations::Facts,
    pub settings: Vec<(usize, &'static str, &'static str)>,
    pub store_calls: Vec<(usize, &'static str)>,
    pub store_urls: Vec<(usize, &'static str)>,
    pub tables: Vec<super::sqlalchemy::Declaration>,
    pub keys: super::keys::Facts,
    pub imports: BTreeMap<String, (String, String)>,
    /// Parenthesized imports span several lines. Keep their static names
    /// and source position for the local dependency resolver.
    pub multiline: Vec<(usize, String, Vec<String>)>,
    pub classes: Vec<(Vec<String>, Document)>,
    pub accesses: Vec<(String, Access)>,
    pub apps: BTreeSet<String>,
    pub routers: BTreeMap<String, Option<super::router::Prefix>>,
    pub mounts: Vec<super::router::Mount>,
    pub bindings: super::router::Bindings,
    pub auth: super::api_access::Declarations,
    pub endpoints: Vec<Endpoint>,
}

pub(super) struct Endpoint {
    pub details: super::api::Handler,
    pub registration: bool,
    pub receiver_file: Option<String>,
    pub protocol: Option<&'static str>,
    pub line: usize,
    pub receiver: String,
    pub method: String,
    pub path: String,
    pub handler: String,
}

pub(super) fn literal<'a>(s: &'a str, n: Node) -> Option<&'a str> {
    if n.kind() != "string" {
        return None;
    }
    let raw = text(s, n);
    let value = quoted(raw)?;
    (value.len() + 2 == raw.len()
        && value.len() <= 1024
        && (value.is_empty() || value.starts_with('/')))
    .then_some(value)
}

impl Unit {
    fn imports(&mut self, s: &str, n: Node) {
        let module = attr(s, n, "module_name").unwrap_or("");
        let multiline =
            !module.is_empty() && !n.has_error() && n.start_position().row != n.end_position().row;
        let mut names = Vec::new();
        for item in children(n) {
            if Some(item) == n.child_by_field_name("module_name") {
                continue;
            }
            let name = attr(s, item, "name").unwrap_or_else(|| text(s, item));
            let alias = attr(s, item, "alias").unwrap_or(name);
            if module.is_empty() && alias == name && name == "cassandra.cluster" {
                self.imports.insert("cassandra".into(), ("cassandra".into(), String::new()));
            }
            if module.is_empty() && alias == name && let Some((top, _)) = name.split_once('.') {
                self.imports.entry(top.into()).or_insert_with(|| (top.into(), String::new()));
            }
            if !ident(alias) {
                continue;
            }
            self.review
                .import_lines
                .entry(alias.to_owned())
                .and_modify(|line| *line = 0)
                .or_insert(n.start_position().row + 1);
            if multiline && ident(name) {
                names.push(name.to_owned());
            }
            let binding = if module.is_empty() {
                (name.into(), String::new())
            } else {
                (module.into(), name.into())
            };
            self.imports.insert(alias.to_string(), binding);
        }
        if multiline {
            self.multiline
                .push((n.start_position().row + 1, module.to_owned(), names));
        }
    }
    pub fn resolve(&self, p: &Project, file: &str, name: &str) -> Option<String> {
        let (prefix, member) = name.split_once('.').unwrap_or((name, ""));
        let Some((module, item)) = self.imports.get(prefix) else {
            return ident(name).then(|| format!("{file}#{name}"));
        };
        let (module, symbol) = if member.is_empty() {
            (module.clone(), item.as_str())
        } else if item.is_empty() {
            (module.clone(), member)
        } else {
            (
                format!(
                    "{module}{}{item}",
                    if module.ends_with('.') { "" } else { "." }
                ),
                member,
            )
        };
        if !ident(symbol) {
            return None;
        }
        let path = python_target(p, file, &module)?;
        Some(format!("{path}#{symbol}"))
    }
    pub(super) fn router(&mut self, name: &str, s: &str, call: Node) -> Option<()> {
        let constructor = attr(s, call, "function")?;
        let (key, member) = constructor.split_once('.').unwrap_or((constructor, ""));
        let (module, item) = self.imports.get(key)?;
        if module != "fastapi" {
            return None;
        }
        let kind = if item.is_empty() {
            member
        } else if member.is_empty() {
            item.as_str()
        } else {
            return None;
        };
        match kind {
            "FastAPI" => {
                self.apps.insert(name.into());
                if let Some(url) = argument(s, call, "openapi_url") {
                    let label = match url.kind() {
                        "none" => "Schema URL disabled · FastAPI",
                        "string" => "Schema URL declared · FastAPI",
                        _ => return Some(()),
                    };
                    self.settings.push((url.start_position().row + 1, "openapi", label));
                }
            }
            "APIRouter" => {
                self.routers.insert(name.into(), super::router::prefix(s, call, &Default::default()));
            }
            _ => return None,
        }
        let requirements = super::api_access::requirements(self, s, argument(s, call, "dependencies"));
        self.auth.scopes.insert(name.into(), requirements);
        Some(())
    }
    pub(super) fn endpoint(&mut self, s: &str, n: Node, handler: &str, function: Node) -> Option<()> {
        let call = n.named_child(0)?;
        if call.has_error() {
            return None;
        }
        let func = call.child_by_field_name("function")?;
        let receiver = attr(s, func, "object")?;
        let method = attr(s, func, "attribute")?;
        if !(self.apps.contains(receiver) || self.routers.contains_key(receiver)) {
            return None;
        }
        let methods: BTreeSet<_> = match method {
            "websocket" => ["WS".to_string()].into(),
            "get" | "post" | "delete" | "put" | "patch" | "head" | "options" | "trace" => {
                [method.to_ascii_uppercase()].into()
            }
            "api_route" => {
                let methods = argument(s, call, "methods")?;
                if !matches!(methods.kind(), "list" | "tuple" | "set")
                    || methods.named_child_count() > 24
                {
                    return None;
                }
                children(methods)
                    .filter_map(|m| {
                        let raw = text(s, m);
                        let name = quoted(raw)?;
                        (raw.len() == name.len() + 2
                            && !name.is_empty()
                            && name.len() <= 16
                            && name.bytes().all(|c| c.is_ascii_alphabetic()))
                        .then(|| name.to_ascii_uppercase())
                    })
                    .collect()
            }
            _ => return None,
        };
        let arg = argument(s, call, "path")
            .or_else(|| children(call.child_by_field_name("arguments")?).next())?;
        let Some(path) = literal(s, arg) else {
            self.review.unresolved += 1;
            return None;
        };
        let protocol = (method == "websocket").then_some("ws");
        for method in methods {
            self.endpoints.push(Endpoint {
                details: super::api::handler(self, s, n, Some(call), function),
                registration: false,
                receiver_file: None,
                protocol,
                line: n.start_position().row + 1,
                receiver: receiver.into(),
                method,
                path: path.into(),
                handler: handler.into(),
            });
        }
        Some(())
    }
}

pub(super) fn parse(file: &str, s: &str, parser: &mut Parser) -> Option<Unit> {
    parse_with(file, s, parser, &Default::default())
}

pub(super) fn parse_with(
    file: &str,
    s: &str,
    parser: &mut Parser,
    rules: &super::registrations::Rules,
) -> Option<Unit> {
    if !(s.contains("class ") || s.contains("def ") || (s.contains('=') && s.contains('/'))
        || s.contains("include_router")
        || s.contains("import "))
    {
        return None;
    }
    let tree = parser.parse(s, None)?;
    let root = tree.root_node();
    let mut unit = Unit::default();
    let mut functions = BTreeMap::new();
    for mut n in children(root) {
        if n.kind() == "function_definition"
            && let Some(id) = attr(s, n, "name")
        {
            functions.insert(id, n);
        }
        if n.kind() == "decorated_definition"
            && let Some(inner) = n.child_by_field_name("definition")
        {
            if inner.kind() == "function_definition"
                && let Some(handler) = attr(s, inner, "name")
            {
                for decorator in children(n).filter(|d| d.kind() == "decorator") {
                    unit.endpoint(s, decorator, handler, inner);
                }
            }
            n = inner;
        }
        match n.kind() {
            "import_from_statement" | "import_statement" => unit.imports(s, n),
            "class_definition" => {
                unit.class(file, s, n);
                unit.sql_class(s, n);
            }
            _ => {
                if let Some(a) = assignment(n) {
                    unit.sql_table(s, a);
                    super::router::bind(&mut unit, s, a);
                    if let Some(name) = attr(s, a, "left").filter(|v| ident(v))
                        && let Some(right) = a.child_by_field_name("right")
                    {
                        unit.apps.remove(name);
                        unit.routers.remove(name);
                        unit.auth.scopes.remove(name);
                        if unit.router(name, s, right).is_none()
                            && let Some(def) = attr(s, right, "function").and_then(|f| functions.get(f))
                        {
                            super::router::factory(&mut unit, s, name, *def, right);
                        }
                        functions.remove(name);
                    }
                } else if n.kind() == "expression_statement"
                    && let Some(call) = n.named_child(0)
                    && call.kind() == "call"
                {
                    super::api::middleware(&mut unit, s, call);
                }
            }
        }
    }
    super::api_access::collect(&mut unit, s, root);
    super::router::collect(&mut unit, s, root);
    super::registrations::extract(&mut unit, s, root, rules);
    unit.contracts = super::service_calls::extract(file, s, root, &unit);
    let mut stack = vec![root];
    while let Some(n) = stack.pop() {
        if n.kind() == "call" && !n.has_error() {
            unit.call(file, s, n);
            if let Some(name) = attr(s, n, "function") {
                let line = n.start_position().row + 1;
                if let Some(store) = super::stores::constructor(&unit, name) {
                    unit.store_calls.push((line, store));
                }
                if unit.imports.get(name.split('.').next().unwrap_or(name))
                    .is_some_and(|(m, _)| m == "fastapi" || m.starts_with("fastapi.security"))
                {
                    super::api::scheme(&mut unit, name, line);
                }
            }
        }
        if n.kind() == "string" && let Some(store) = super::stores::url(text(s, n)) {
            unit.store_urls.push((n.start_position().row + 1, store));
        }
        stack.extend(children(n));
    }
    unit.keys = super::keys::python(&unit, s, root);
    Some(unit)
}

pub(super) fn parser() -> Parser {
    let mut parser = Parser::new();
    parser
        .set_language(&tree_sitter_python::LANGUAGE.into())
        .expect("bundled Python grammar");
    parser
}
