//! TypeScript and JavaScript route declarations, from one syntax tree per
//! file. NestJS controllers and the router calls of Express, Koa, Hono and
//! Fastify, with mount prefixes followed across relative imports. Each style
//! runs only where the assisted scan confirmed it, or where it ran before
//! reviews existed.
use super::{
    extractors::active,
    model::{ClientCall, Route},
    routes::js,
    scan::{Project, has_extension, normalize_target},
};
use std::collections::BTreeMap;
use tree_sitter::{Node, Parser};

const NEST: &[(&str, &str)] = &[
    ("Get", "GET"),
    ("Post", "POST"),
    ("Put", "PUT"),
    ("Patch", "PATCH"),
    ("Delete", "DELETE"),
    ("Head", "HEAD"),
    ("Options", "OPTIONS"),
    ("All", "ALL"),
];
const METHODS: &[&str] = &["get", "post", "put", "patch", "delete", "head", "options", "all"];
/// How deep constant imports are followed.
const DEPTH: usize = 12;

fn language(file: &str) -> Option<tree_sitter::Language> {
    if has_extension(file, &["ts", "mts", "cts"]) {
        Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into())
    } else if has_extension(file, &["tsx", "js", "jsx", "mjs", "cjs"]) {
        Some(tree_sitter_typescript::LANGUAGE_TSX.into())
    } else {
        None
    }
}

fn children(n: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    (0..n.named_child_count()).filter_map(move |i| n.named_child(i)).filter(|n| n.kind() != "comment")
}

fn walk<'t>(n: Node<'t>, visit: &mut impl FnMut(Node<'t>)) {
    visit(n);
    let mut cursor = n.walk();
    for child in n.named_children(&mut cursor) {
        walk(child, visit);
    }
}

/// Strips `x as const`, `x satisfies T`, `(x)` and `x!`.
fn bare(mut n: Node<'_>) -> Node<'_> {
    while matches!(n.kind(), "as_expression" | "satisfies_expression" | "parenthesized_expression" | "non_null_expression")
        && let Some(inner) = n.named_child(0)
    {
        n = inner;
    }
    n
}

/// A library a file imports, by local name: `(specifier, imported name)`.
type Imports = BTreeMap<String, (String, String)>;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Style {
    Express,
    Koa,
    Hono,
    Fastify,
}

impl Style {
    fn name(self) -> &'static str {
        match self {
            Style::Express => "express",
            Style::Koa => "koa",
            Style::Hono => "hono",
            Style::Fastify => "fastify",
        }
    }

    fn of(specifier: &str) -> Option<Self> {
        match specifier {
            "express" => Some(Style::Express),
            "koa-router" | "@koa/router" => Some(Style::Koa),
            "hono" => Some(Style::Hono),
            "fastify" => Some(Style::Fastify),
            _ => None,
        }
    }
}

/// A target of a mount: a local router or an export of another file.
#[derive(Clone, Debug)]
enum Target {
    Local(String),
    Import(String, String),
}

#[derive(Debug)]
struct Mount {
    at: usize,
    from: String,
    prefix: String,
    target: Target,
}

#[derive(Debug)]
struct Call {
    at: usize,
    receiver: String,
    method: String,
    path: String,
    line: usize,
    handler: Option<String>,
}

/// What one file declares. Receivers are local names, or `name@offset` for
/// a function parameter.
#[derive(Default, Debug)]
struct Unit {
    imports: Imports,
    constants: BTreeMap<String, String>,
    /// Receiver → style and its own base path.
    receivers: BTreeMap<String, (Style, String)>,
    calls: Vec<Call>,
    mounts: Vec<Mount>,
    /// Export name → receiver.
    exports: BTreeMap<String, String>,
    nest: Vec<Route>,
    /// Constant references to resolve through imports: route index, prefix
    /// expression parts and path.
    deferred: Vec<(usize, Vec<Value>, Vec<Value>)>,
}

/// A path value, known now or named by an imported constant.
#[derive(Clone, Debug)]
enum Value {
    Known(String),
    Imported(String),
}

struct File<'a> {
    text: &'a str,
}

impl<'a> File<'a> {
    fn text(&self, n: Node) -> &'a str {
        &self.text[n.byte_range()]
    }

    fn string(&self, n: Node) -> Option<String> {
        let n = bare(n);
        match n.kind() {
            "string" => {
                let raw = self.text(n);
                Some(raw.get(1..raw.len().saturating_sub(1))?.to_owned())
            }
            "template_string" if !children(n).any(|c| c.kind() == "template_substitution") => {
                let raw = self.text(n);
                Some(raw.get(1..raw.len().saturating_sub(1))?.to_owned())
            }
            _ => None,
        }
    }

    /// A reference such as `PREFIX` or `ROUTES.USERS`.
    fn reference(&self, n: Node) -> Option<String> {
        let n = bare(n);
        match n.kind() {
            "identifier" => Some(self.text(n).to_owned()),
            "member_expression" => {
                let object = self.reference(n.child_by_field_name("object")?)?;
                let property = n.child_by_field_name("property")?;
                (property.kind() == "property_identifier").then(|| format!("{object}.{}", self.text(property)))
            }
            _ => None,
        }
    }

    /// Path values of a decorator or call argument. Unknown expressions give
    /// none, so no route gets a guessed path.
    fn values(&self, n: Node, unit: &Unit) -> Option<Vec<Value>> {
        let n = bare(n);
        if let Some(s) = self.string(n) {
            return Some(vec![Value::Known(s)]);
        }
        match n.kind() {
            "array" => children(n).map(|c| self.values(c, unit)).collect::<Option<Vec<_>>>().map(|v| v.concat()),
            "object" => {
                let path = children(n).find(|p| {
                    p.kind() == "pair" && p.child_by_field_name("key").is_some_and(|k| matches!(self.text(k), "path" | "'path'" | "\"path\""))
                });
                match path {
                    Some(pair) => self.values(pair.child_by_field_name("value")?, unit),
                    None => Some(vec![Value::Known(String::new())]),
                }
            }
            _ => {
                let name = self.reference(n)?;
                if let Some(value) = unit.constants.get(&name) {
                    return Some(vec![Value::Known(value.clone())]);
                }
                let head = name.split('.').next().unwrap_or(&name);
                unit.imports.contains_key(head).then(|| vec![Value::Imported(name)])
            }
        }
    }
}

fn join(parts: &[&str]) -> String {
    let segments: Vec<&str> = parts.iter().flat_map(|p| p.split('/')).filter(|s| !s.is_empty()).collect();
    format!("/{}", segments.join("/"))
}

fn line(n: Node) -> usize {
    n.start_position().row + 1
}

/// Local name → library for imports and `require` calls.
fn imports(f: &File, root: Node, unit: &mut Unit) {
    for node in children(root) {
        if node.kind() == "import_statement" {
            let Some(source) = node.child_by_field_name("source").and_then(|s| f.string(s)) else { continue };
            walk(node, &mut |n| match n.kind() {
                "import_clause" => {
                    if let Some(default) = children(n).find(|c| c.kind() == "identifier") {
                        unit.imports.insert(f.text(default).into(), (source.clone(), "default".into()));
                    }
                }
                "namespace_import" => {
                    if let Some(name) = children(n).find(|c| c.kind() == "identifier") {
                        unit.imports.insert(f.text(name).into(), (source.clone(), "*".into()));
                    }
                }
                "import_specifier" => {
                    let Some(name) = n.child_by_field_name("name") else { return };
                    let local = n.child_by_field_name("alias").unwrap_or(name);
                    unit.imports.insert(f.text(local).into(), (source.clone(), f.text(name).into()));
                }
                _ => {}
            });
        }
    }
    // `const express = require('express')` and `const { Router } = require(…)`.
    walk(root, &mut |n| {
        if n.kind() != "variable_declarator" {
            return;
        }
        let (Some(name), Some(value)) = (n.child_by_field_name("name"), n.child_by_field_name("value")) else { return };
        let Some(source) = required(f, bare(value)) else { return };
        match name.kind() {
            "identifier" => {
                unit.imports.insert(f.text(name).into(), (source, "default".into()));
            }
            "object_pattern" => {
                for part in children(name) {
                    let (imported, local) = match part.kind() {
                        "shorthand_property_identifier_pattern" => (f.text(part), f.text(part)),
                        "pair_pattern" => match (part.child_by_field_name("key"), part.child_by_field_name("value")) {
                            (Some(k), Some(v)) => (f.text(k), f.text(v)),
                            _ => continue,
                        },
                        _ => continue,
                    };
                    unit.imports.insert(local.into(), (source.clone(), imported.into()));
                }
            }
            _ => {}
        }
    });
}

/// The specifier of `require('x')`, `import('x')` or `require('x').default`.
fn required(f: &File, n: Node) -> Option<String> {
    let n = bare(n);
    let n = if n.kind() == "member_expression" { n.child_by_field_name("object")? } else { n };
    if n.kind() == "await_expression" {
        return required(f, n.named_child(0)?);
    }
    if n.kind() != "call_expression" {
        return None;
    }
    let function = n.child_by_field_name("function")?;
    if !matches!(f.text(function), "require" | "import") {
        return None;
    }
    f.string(children(n.child_by_field_name("arguments")?).next()?)
}

/// Top-level `const NAME = 'x'` and `const ROUTES = { USERS: 'users' }`.
fn constants(f: &File, root: Node, unit: &mut Unit) {
    for node in children(root) {
        let node = if node.kind() == "export_statement" { node.child_by_field_name("declaration").unwrap_or(node) } else { node };
        if !matches!(node.kind(), "lexical_declaration" | "variable_declaration") {
            continue;
        }
        for declarator in children(node).filter(|c| c.kind() == "variable_declarator") {
            let (Some(name), Some(value)) = (declarator.child_by_field_name("name"), declarator.child_by_field_name("value")) else { continue };
            if name.kind() != "identifier" {
                continue;
            }
            object_constants(f, f.text(name), bare(value), &mut unit.constants, 0);
        }
    }
}

fn object_constants(f: &File, name: &str, value: Node, out: &mut BTreeMap<String, String>, depth: usize) {
    if let Some(s) = f.string(value) {
        out.insert(name.to_owned(), s);
    } else if value.kind() == "object" && depth < 4 {
        for pair in children(value).filter(|p| p.kind() == "pair") {
            let (Some(key), Some(inner)) = (pair.child_by_field_name("key"), pair.child_by_field_name("value")) else { continue };
            let key = f.string(key).unwrap_or_else(|| f.text(key).to_owned());
            object_constants(f, &format!("{name}.{key}"), bare(inner), out, depth + 1);
        }
    }
}

fn decorators<'t>(node: Node<'t>) -> Vec<Node<'t>> {
    let mut found: Vec<Node> = children(node).filter(|c| c.kind() == "decorator").collect();
    if let Some(parent) = node.parent().filter(|p| p.kind() == "export_statement") {
        found.extend(children(parent).filter(|c| c.kind() == "decorator"));
    }
    found
}

/// `@Name(args)` → name and argument nodes.
fn decorator<'t>(f: &File, n: Node<'t>) -> Option<(&'static str, Vec<Node<'t>>)> {
    let call = n.named_child(0)?;
    let (callee, args) = match call.kind() {
        "call_expression" => (call.child_by_field_name("function")?, children(call.child_by_field_name("arguments")?).collect()),
        _ => (call, vec![]),
    };
    let name = f.text(callee);
    let known = NEST.iter().map(|(d, _)| *d).chain(["Controller", "GrpcMethod", "GrpcStreamMethod"]).find(|d| *d == name)?;
    Some((known, args))
}

fn nest(f: &File, root: Node, file: &str, unit: &mut Unit) {
    walk(root, &mut |class| {
        if !matches!(class.kind(), "class_declaration" | "class" | "abstract_class_declaration") {
            return;
        }
        let Some(prefixes) = decorators(class).into_iter().filter_map(|d| decorator(f, d)).find(|(n, _)| *n == "Controller").map(|(_, args)| {
            match args.first() {
                Some(arg) => f.values(*arg, unit),
                None => Some(vec![Value::Known(String::new())]),
            }
        }) else {
            return;
        };
        let class_name = class.child_by_field_name("name").map_or("", |n| f.text(n));
        let Some(body) = class.child_by_field_name("body") else { return };
        let mut pending = vec![];
        for member in children(body) {
            if member.kind() == "decorator" {
                pending.push(member);
                continue;
            }
            if member.kind() != "method_definition" {
                pending.clear();
                continue;
            }
            let mut found = std::mem::take(&mut pending);
            found.extend(children(member).filter(|c| c.kind() == "decorator"));
            let method = member.child_by_field_name("name").map_or("", |n| f.text(n));
            for d in found {
                let Some((name, args)) = decorator(f, d) else { continue };
                if matches!(name, "GrpcMethod" | "GrpcStreamMethod") {
                    let service = args.first().and_then(|a| f.string(*a));
                    let operation = args.get(1).and_then(|a| f.string(*a)).or_else(|| {
                        // Without an operation, Nest uses the method name in UpperCamelCase.
                        let mut chars = method.chars();
                        chars.next().map(|c| c.to_ascii_uppercase().to_string() + chars.as_str())
                    });
                    if let (Some(service), Some(operation)) = (service, operation)
                        && service.split('.').all(super::native::ident)
                        && super::native::ident(&operation)
                    {
                        unit.nest.push(route(file, line(d), "gRPC", format!("{service}/{operation}"), format!("{class_name}.{method}"), "scan", Some("grpc")));
                    }
                    continue;
                }
                let Some((_, verb)) = NEST.iter().find(|(n, _)| *n == name) else { continue };
                let Some(paths) = (match args.first() {
                    Some(arg) => f.values(*arg, unit),
                    None => Some(vec![Value::Known(String::new())]),
                }) else {
                    continue;
                };
                let Some(prefixes) = prefixes.clone() else { continue };
                for prefix in &prefixes {
                    for path in &paths {
                        let index = unit.nest.len();
                        let handler = format!("{class_name}.{method}");
                        match (prefix, path) {
                            (Value::Known(p), Value::Known(q)) => {
                                unit.nest.push(route(file, line(d), verb, join(&[p, q]), handler, "scan", None));
                            }
                            _ => {
                                unit.nest.push(route(file, line(d), verb, String::new(), handler, "scan", None));
                                unit.deferred.push((index, vec![prefix.clone()], vec![path.clone()]));
                            }
                        }
                    }
                }
            }
        }
    });
}

fn route(file: &str, line: usize, method: &str, path: String, handler: String, source: &str, protocol: Option<&str>) -> Route {
    Route {
        line: Some(line),
        protocol: protocol.map(str::to_owned),
        method: method.to_owned(),
        path,
        handler,
        file: file.to_owned(),
        source: source.to_owned(),
        access: Default::default(),
        mount_hint: false,
    }
}

/// The style of a constructor call such as `express.Router()`, `new Hono()`
/// or `fastify()`, with its own base path.
fn constructed(f: &File, value: Node, unit: &Unit) -> Option<(Style, String)> {
    let value = bare(value);
    let value = if value.kind() == "await_expression" { bare(value.named_child(0)?) } else { value };
    // `new Hono().basePath('/api')` and `router.prefix('/x')` chains.
    if value.kind() == "call_expression"
        && let Some(callee) = value.child_by_field_name("function").filter(|c| c.kind() == "member_expression")
        && let Some(property) = callee.child_by_field_name("property").map(|p| f.text(p))
        && matches!(property, "basePath" | "prefix")
        && let Some((style, base)) = constructed(f, callee.child_by_field_name("object")?, unit)
    {
        let path = children(value.child_by_field_name("arguments")?).next().and_then(|a| f.string(a))?;
        return Some((style, join(&[&base, &path])));
    }
    let (callee, args) = match value.kind() {
        "call_expression" => (value.child_by_field_name("function")?, value.child_by_field_name("arguments")),
        "new_expression" => (value.child_by_field_name("constructor")?, value.child_by_field_name("arguments")),
        _ => return None,
    };
    let library = |name: &str| unit.imports.get(name).and_then(|(s, i)| Some((Style::of(s)?, i.as_str())));
    let style = match callee.kind() {
        "identifier" => match library(f.text(callee))? {
            (Style::Express, "default" | "*" | "Router") => Style::Express,
            (Style::Koa, _) => Style::Koa,
            (Style::Hono, "Hono" | "default") => Style::Hono,
            (Style::Fastify, "default" | "fastify" | "*") => Style::Fastify,
            _ => return None,
        },
        "member_expression" => {
            let object = callee.child_by_field_name("object")?;
            let property = f.text(callee.child_by_field_name("property")?);
            match (library(f.text(object))?, property) {
                ((Style::Express, _), "Router") => Style::Express,
                ((Style::Fastify, _), "default" | "fastify") => Style::Fastify,
                _ => return None,
            }
        }
        _ => return None,
    };
    // `new Router({ prefix: '/x' })` for Koa.
    let base = args
        .and_then(|a| children(a).next())
        .filter(|o| o.kind() == "object" && style == Style::Koa)
        .and_then(|o| {
            children(o).find(|p| p.kind() == "pair" && p.child_by_field_name("key").is_some_and(|k| f.text(k) == "prefix"))
        })
        .and_then(|p| f.string(p.child_by_field_name("value")?))
        .unwrap_or_default();
    Some((style, base))
}

/// Receivers: routers built in this file and parameters of plugin functions.
fn receivers(f: &File, root: Node, unit: &mut Unit) {
    let fastify = unit.imports.values().any(|(s, _)| s == "fastify");
    let mut found = BTreeMap::new();
    walk(root, &mut |n| match n.kind() {
        "variable_declarator" => {
            if let (Some(name), Some(value)) = (n.child_by_field_name("name"), n.child_by_field_name("value"))
                && name.kind() == "identifier"
                && let Some(kind) = constructed(f, value, unit)
            {
                found.insert(f.text(name).to_owned(), kind);
            }
        }
        "required_parameter" | "optional_parameter" | "identifier"
            if n.parent().is_some_and(|p| p.kind() == "formal_parameters") || n.kind() != "identifier" =>
        {
            let name = if n.kind() == "identifier" { n } else { match n.child_by_field_name("pattern") { Some(p) if p.kind() == "identifier" => p, _ => return } };
            let annotation = n.child_by_field_name("type").map_or("", |t| f.text(t));
            let style = if annotation.contains("FastifyInstance") || (fastify && f.text(name) == "fastify") {
                Style::Fastify
            } else if annotation.contains("Router") && unit.imports.values().any(|(s, _)| s == "express") {
                Style::Express
            } else {
                return;
            };
            found.insert(format!("{}@{}", f.text(name), name.start_byte()), (style, String::new()));
        }
        _ => {}
    });
    unit.receivers = found;
}

/// The receiver a name refers to at `at`: a local router, or the parameter
/// of the innermost enclosing function that declares it.
fn receiver(f: &File, unit: &Unit, name: &str, at: Node) -> Option<String> {
    let mut scope = at.parent();
    while let Some(node) = scope {
        if matches!(node.kind(), "function_declaration" | "function_expression" | "arrow_function" | "method_definition" | "function")
            && let Some(params) = node.child_by_field_name("parameters")
        {
            for param in children(params) {
                let id = if param.kind() == "identifier" { Some(param) } else { param.child_by_field_name("pattern") };
                if let Some(id) = id.filter(|i| f.text(*i) == name) {
                    let key = format!("{name}@{}", id.start_byte());
                    return unit.receivers.contains_key(&key).then_some(key);
                }
            }
        } else if node.kind() == "arrow_function"
            && let Some(param) = node.child_by_field_name("parameter").filter(|p| f.text(*p) == name)
        {
            let key = format!("{name}@{}", param.start_byte());
            return unit.receivers.contains_key(&key).then_some(key);
        }
        scope = node.parent();
    }
    unit.receivers.contains_key(name).then(|| name.to_owned())
}

/// The receiver and chained path of `router.route('/x').get(…)`.
fn chain(f: &File, unit: &Unit, object: Node) -> Option<(String, String)> {
    let object = bare(object);
    match object.kind() {
        "identifier" => Some((receiver(f, unit, f.text(object), object)?, String::new())),
        "call_expression" => {
            let callee = object.child_by_field_name("function").filter(|c| c.kind() == "member_expression")?;
            let property = f.text(callee.child_by_field_name("property")?);
            let (receiver, base) = chain(f, unit, callee.child_by_field_name("object")?)?;
            let first = children(object.child_by_field_name("arguments")?).next();
            match property {
                "route" if first.is_some_and(|a| f.string(a).is_some()) => {
                    Some((receiver, join(&[&base, &f.string(first?)?])))
                }
                _ if METHODS.contains(&property) => Some((receiver, base)),
                _ => None,
            }
        }
        _ => None,
    }
}

fn target(f: &File, unit: &Unit, n: Node, at: Node) -> Option<Target> {
    let n = bare(n);
    if let Some(specifier) = required(f, n) {
        return Some(Target::Import(specifier, "default".into()));
    }
    match n.kind() {
        "identifier" => {
            let name = f.text(n);
            if let Some(local) = receiver(f, unit, name, at) {
                return Some(Target::Local(local));
            }
            let (specifier, imported) = unit.imports.get(name)?;
            Some(Target::Import(specifier.clone(), imported.clone()))
        }
        // Koa mounts `other.routes()`.
        "call_expression" => {
            let callee = n.child_by_field_name("function").filter(|c| c.kind() == "member_expression")?;
            matches!(f.text(callee.child_by_field_name("property")?), "routes" | "middleware")
                .then_some(())?;
            target(f, unit, callee.child_by_field_name("object")?, at)
        }
        _ => None,
    }
}

fn calls(f: &File, root: Node, unit: &mut Unit) {
    let mut calls = vec![];
    let mut mounts = vec![];
    walk(root, &mut |n| {
        if n.kind() != "call_expression" {
            return;
        }
        let (Some(callee), Some(args)) = (n.child_by_field_name("function"), n.child_by_field_name("arguments")) else { return };
        if callee.kind() != "member_expression" {
            return;
        }
        let Some(property) = callee.child_by_field_name("property").map(|p| f.text(p)) else { return };
        let Some(object) = callee.child_by_field_name("object") else { return };
        let Some((receiver, base)) = chain(f, unit, object) else { return };
        let style = unit.receivers[&receiver].0;
        let args: Vec<Node> = children(args).collect();
        let handler = |args: &[Node]| {
            args.last()
                .filter(|a| matches!(a.kind(), "identifier" | "member_expression"))
                .map(|a| f.text(*a).to_owned())
                .filter(|h| h.len() <= 80)
        };
        // Express: `router.route('/x').get(handler)` takes its path from the chain.
        if METHODS.contains(&property) && !base.is_empty() && !args.is_empty() && args.first().and_then(|a| f.string(*a)).is_none() {
            calls.push(Call { at: n.end_byte(), receiver, method: property.to_ascii_uppercase(), path: base, line: line(n), handler: handler(&args) });
            return;
        }
        if METHODS.contains(&property) && let Some(path) = args.first().and_then(|a| f.string(*a)) {
            // A client call like `api.get('/x')` has no handler.
            if args.len() >= 2 {
                calls.push(Call { at: n.end_byte(), receiver, method: property.to_ascii_uppercase(), path: join(&[&base, &path]), line: line(n), handler: handler(&args) });
            }
            return;
        }
        if property == "route" && base.is_empty() {
            match (style, args.first()) {
                // Fastify: `fastify.route({ method, url, handler })`.
                (Style::Fastify, Some(options)) if options.kind() == "object" => {
                    let field = |key: &str| children(*options).find(|p| p.kind() == "pair" && p.child_by_field_name("key").is_some_and(|k| f.text(k) == key))
                        .and_then(|p| p.child_by_field_name("value"));
                    let Some(path) = field("url").or_else(|| field("path")).and_then(|v| f.string(v)) else { return };
                    let methods: Vec<String> = match field("method") {
                        Some(m) if m.kind() == "array" => children(m).filter_map(|v| f.string(v)).collect(),
                        Some(m) => f.string(m).into_iter().collect(),
                        None => vec![],
                    };
                    let handler = field("handler").filter(|h| matches!(h.kind(), "identifier" | "member_expression")).map(|h| f.text(h).to_owned());
                    for method in methods {
                        calls.push(Call { at: n.end_byte(), receiver: receiver.clone(), method: method.to_ascii_uppercase(), path: path.clone(), line: line(n), handler: handler.clone() });
                    }
                }
                // Hono: `app.route('/users', users)`.
                (Style::Hono, Some(prefix)) => {
                    if let (Some(prefix), Some(t)) = (f.string(*prefix), args.get(1).and_then(|a| target(f, unit, *a, n))) {
                        mounts.push(Mount { at: n.end_byte(), from: receiver, prefix, target: t });
                    }
                }
                _ => {}
            }
            return;
        }
        // Hono: `app.on('GET', '/x', handler)`.
        if property == "on" && style == Style::Hono && args.len() >= 3 && let Some(path) = f.string(args[1]) {
            let methods: Vec<String> = match args[0].kind() {
                "array" => children(args[0]).filter_map(|v| f.string(v)).collect(),
                _ => f.string(args[0]).into_iter().collect(),
            };
            for method in methods {
                calls.push(Call { at: n.end_byte(), receiver: receiver.clone(), method: method.to_ascii_uppercase(), path: join(&[&base, &path]), line: line(n), handler: handler(&args) });
            }
            return;
        }
        // Express and Koa: `app.use('/prefix', …, router)`.
        if property == "use" && matches!(style, Style::Express | Style::Koa) {
            let (prefix, rest) = match args.first().and_then(|a| f.string(*a)) {
                Some(p) => (p, &args[1..]),
                None => (String::new(), &args[..]),
            };
            for arg in rest {
                if let Some(t) = target(f, unit, *arg, n) {
                    mounts.push(Mount { at: n.end_byte(), from: receiver.clone(), prefix: join(&[&base, &prefix]), target: t });
                }
            }
            return;
        }
        // Fastify: `app.register(plugin, { prefix: '/x' })`.
        if property == "register" && style == Style::Fastify && let Some(plugin) = args.first() {
            let prefix = args.get(1).filter(|o| o.kind() == "object").and_then(|o| {
                children(*o).find(|p| p.kind() == "pair" && p.child_by_field_name("key").is_some_and(|k| f.text(k) == "prefix"))
            }).and_then(|p| f.string(p.child_by_field_name("value")?)).unwrap_or_default();
            if let Some(t) = target(f, unit, *plugin, n) {
                mounts.push(Mount { at: n.end_byte(), from: receiver, prefix, target: t });
            }
        }
    });
    unit.calls = calls;
    unit.mounts = mounts;
}

/// Export name → receiver: `export default router`, `module.exports = router`,
/// `export const router = …` and exported plugin functions.
fn exports(f: &File, root: Node, unit: &mut Unit) {
    let plugin = |function: Node| -> Option<String> {
        let params = function.child_by_field_name("parameters").or_else(|| function.child_by_field_name("parameter"))?;
        let first = if params.kind() == "formal_parameters" { children(params).next()? } else { params };
        let id = if first.kind() == "identifier" { first } else { first.child_by_field_name("pattern")? };
        let key = format!("{}@{}", f.text(id), id.start_byte());
        unit.receivers.contains_key(&key).then_some(key)
    };
    let value = |n: Node| -> Option<String> {
        let n = bare(n);
        match n.kind() {
            "identifier" => unit.receivers.contains_key(f.text(n)).then(|| f.text(n).to_owned()),
            "function_expression" | "arrow_function" | "function" | "function_declaration" => plugin(n),
            // `fp(async (fastify) => …)` wraps a Fastify plugin.
            "call_expression" => children(n.child_by_field_name("arguments")?).find_map(|a| {
                matches!(a.kind(), "function_expression" | "arrow_function" | "function").then(|| plugin(a)).flatten()
            }),
            _ => None,
        }
    };
    let mut found = BTreeMap::new();
    for node in children(root) {
        match node.kind() {
            "export_statement" => {
                let default = children(node).any(|c| f.text(c) == "default") || f.text(node).starts_with("export default");
                if let Some(declaration) = node.child_by_field_name("declaration") {
                    if matches!(declaration.kind(), "function_declaration" | "generator_function_declaration") {
                        let name = if default { "default".to_owned() } else { declaration.child_by_field_name("name").map_or(String::new(), |n| f.text(n).to_owned()) };
                        if let Some(r) = plugin(declaration) {
                            found.insert(name, r);
                        }
                    }
                    for declarator in children(declaration).filter(|c| c.kind() == "variable_declarator") {
                        if let (Some(name), Some(v)) = (declarator.child_by_field_name("name"), declarator.child_by_field_name("value"))
                            && let Some(r) = value(v).or_else(|| unit.receivers.contains_key(f.text(name)).then(|| f.text(name).to_owned()))
                        {
                            found.insert(f.text(name).to_owned(), r);
                        }
                    }
                } else if let Some(v) = node.child_by_field_name("value") {
                    if let Some(r) = value(v) {
                        found.insert("default".to_owned(), r);
                    }
                } else {
                    walk(node, &mut |s| {
                        if s.kind() == "export_specifier"
                            && let Some(name) = s.child_by_field_name("name")
                            && unit.receivers.contains_key(f.text(name))
                        {
                            let exported = s.child_by_field_name("alias").unwrap_or(name);
                            found.insert(f.text(exported).to_owned(), f.text(name).to_owned());
                        }
                    });
                }
            }
            // `module.exports = router` and `export = router`.
            "expression_statement" => {
                if let Some(a) = node.named_child(0).filter(|a| a.kind() == "assignment_expression")
                    && a.child_by_field_name("left").is_some_and(|l| f.text(l) == "module.exports")
                    && let Some(r) = a.child_by_field_name("right").and_then(value)
                {
                    found.insert("default".to_owned(), r);
                }
            }
            _ => {}
        }
    }
    unit.exports = found;
}

fn candidate(text: &str) -> bool {
    text.contains("@Controller")
        || ["express", "koa-router", "@koa/router", "hono", "fastify"].iter().any(|p| text.contains(p))
}

fn parse(parser: &mut Parser, file: &str, text: &str, full: bool) -> Option<Unit> {
    parser.set_language(&language(file)?).ok()?;
    let tree = parser.parse(text, None)?;
    let root = tree.root_node();
    let f = File { text };
    let mut unit = Unit::default();
    imports(&f, root, &mut unit);
    constants(&f, root, &mut unit);
    if full {
        if text.contains("@Controller") {
            nest(&f, root, file, &mut unit);
        }
        receivers(&f, root, &mut unit);
        if !unit.receivers.is_empty() {
            calls(&f, root, &mut unit);
            exports(&f, root, &mut unit);
        }
    }
    Some(unit)
}

/// Resolves a constant imported by `file`, following re-exports.
fn imported(project: &Project, parser: &mut Parser, cache: &mut BTreeMap<String, Option<Unit>>, file: &str, name: &str, depth: usize) -> Option<String> {
    if depth > DEPTH {
        return None;
    }
    let unit = load(project, parser, cache, file)?;
    if let Some(value) = unit.constants.get(name) {
        return Some(value.clone());
    }
    let (head, rest) = name.split_once('.').map_or((name, None), |(h, r)| (h, Some(r)));
    let (specifier, imported_name) = unit.imports.get(head)?.clone();
    let target = project.resolve(file, &specifier)?;
    let name = match (imported_name.as_str(), rest) {
        ("*", Some(rest)) => rest.to_owned(),
        (_, Some(rest)) => format!("{imported_name}.{rest}"),
        (_, None) => imported_name,
    };
    imported(project, parser, cache, &target, &name, depth + 1)
}

fn load<'c>(project: &Project, parser: &mut Parser, cache: &'c mut BTreeMap<String, Option<Unit>>, file: &str) -> Option<&'c Unit> {
    if !cache.contains_key(file) {
        let unit = project.texts.get(file).and_then(|text| parse(parser, file, text, false));
        cache.insert(file.to_owned(), unit);
    }
    cache.get(file)?.as_ref()
}

/// Every TypeScript and JavaScript route of the project.
pub(super) fn routes(project: &Project) -> Vec<Route> {
    let mut parser = Parser::new();
    let mut units = BTreeMap::new();
    for (file, text) in project.code_files() {
        let nest = active(project, file, "nest");
        let any = nest || ["express", "koa", "hono", "fastify"].iter().any(|s| active(project, file, s));
        if !any || !candidate(text) {
            continue;
        }
        if let Some(mut unit) = parse(&mut parser, file, text, true) {
            if !nest {
                unit.nest.clear();
            }
            units.insert(file.clone(), unit);
        }
    }
    // Imported constants in Nest prefixes and paths.
    let mut cache = BTreeMap::new();
    for (file, unit) in &mut units {
        for (index, prefix, path) in std::mem::take(&mut unit.deferred) {
            let mut resolve = |v: &Value| match v {
                Value::Known(s) => Some(s.clone()),
                Value::Imported(name) => imported(project, &mut parser, &mut cache, file, name, 0),
            };
            match (resolve(&prefix[0]), resolve(&path[0])) {
                (Some(p), Some(q)) => unit.nest[index].path = join(&[&p, &q]),
                // An unknown prefix would place the route at a wrong path.
                _ => unit.nest[index].method.clear(),
            }
        }
        unit.nest.retain(|r| !r.method.is_empty());
    }
    let mut result: Vec<Route> = units.values_mut().flat_map(|u| std::mem::take(&mut u.nest)).collect();
    let prefixes = prefixes(project, &units);
    for (file, unit) in &units {
        for call in &unit.calls {
            let (style, base) = &unit.receivers[&call.receiver];
            if !active(project, file, style.name()) {
                continue;
            }
            for prefix in prefixes.of(file, &call.receiver, call.at) {
                let path = join(&[&prefix, base, &call.path]);
                if matches!(style, Style::Express | Style::Hono) && !js::static_path(&path) {
                    continue;
                }
                let handler = call.handler.clone().unwrap_or_else(|| format!("{file}:{}", call.line));
                result.push(route(file, call.line, &call.method, path, handler, style.name(), None));
            }
        }
    }
    result.sort_by(|a, b| (&a.file, a.line, &a.method, &a.path).cmp(&(&b.file, b.line, &b.method, &b.path)));
    result.dedup();
    result
}

fn prefixes(project: &Project, units: &BTreeMap<String, Unit>) -> js::Prefixes {
    let mut prefixes = js::Prefixes::default();
    for (file, unit) in units {
        for mount in &unit.mounts {
            let target = match &mount.target {
                Target::Local(name) => Some((file.clone(), name.clone())),
                Target::Import(specifier, name) => project.resolve(file, specifier).and_then(|t| {
                    let receiver = units.get(&t)?.exports.get(name)?.clone();
                    Some((t, receiver))
                }),
            };
            if let Some(target) = target {
                let (style, base) = &unit.receivers[&mount.from];
                let prefix = join(&[base, &mount.prefix]);
                let copied_at = (*style == Style::Hono).then_some(mount.at);
                prefixes.add(target, (file.clone(), mount.from.clone()), prefix, copied_at);
            }
        }
    }
    prefixes
}

/// `fetch(url, { method })` and `window.fetch(...)` calls from the syntax tree.
pub(super) fn client_calls(file: &str, text: &str) -> Vec<ClientCall> {
    if !text.contains("fetch") {
        return Vec::new();
    }
    let lang = language(file).unwrap_or_else(|| tree_sitter_typescript::LANGUAGE_TSX.into());
    let mut parser = Parser::new();
    if parser.set_language(&lang).is_err() {
        return Vec::new();
    }
    let Some(tree) = parser.parse(text, None) else {
        return Vec::new();
    };
    let f = File { text };
    let mut calls = Vec::new();
    walk(tree.root_node(), &mut |n| {
        if n.kind() != "call_expression" {
            return;
        }
        let (Some(callee), Some(args)) = (
            n.child_by_field_name("function").map(bare),
            n.child_by_field_name("arguments"),
        ) else {
            return;
        };
        let is_fetch = match callee.kind() {
            "identifier" => f.text(callee) == "fetch",
            "member_expression" => {
                let object = callee.child_by_field_name("object").map(bare);
                let property = callee.child_by_field_name("property");
                object.is_some_and(|o| o.kind() == "identifier" && f.text(o) == "window")
                    && property.is_some_and(|p| p.kind() == "property_identifier" && f.text(p) == "fetch")
            }
            _ => false,
        };
        if !is_fetch {
            return;
        }
        let mut args = children(args);
        let Some(first) = args.next().map(bare) else {
            return;
        };
        let raw = match first.kind() {
            "string" | "template_string" => {
                let raw = f.text(first);
                let Some(inner) = raw.get(1..raw.len().saturating_sub(1)) else { return };
                inner
            }
            _ => return,
        };
        let Some(path) = normalize_target(raw) else {
            return;
        };
        let method = args
            .next()
            .map(bare)
            .filter(|o| o.kind() == "object")
            .and_then(|options| {
                children(options).find_map(|p| {
                    (p.kind() == "pair"
                        && p.child_by_field_name("key")
                            .is_some_and(|k| matches!(f.text(k), "method" | "'method'" | "\"method\"")))
                        .then(|| p.child_by_field_name("value").and_then(|v| f.string(v)))
                        .flatten()
                })
            })
            .map_or_else(|| "GET".to_owned(), |s| s.to_ascii_uppercase());
        calls.push(ClientCall {
            file: file.to_owned(),
            line: line(n),
            method,
            path,
            route: None,
        });
    });
    calls
}

/// NestJS routes of one file, for tests elsewhere.
#[cfg(test)]
pub(super) fn nest_routes(file: &str, text: &str) -> Vec<Route> {
    parse(&mut Parser::new(), file, text, true).map(|u| u.nest).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit(file: &str, text: &str) -> Unit {
        parse(&mut Parser::new(), file, text, true).unwrap()
    }

    #[test]
    fn nest_reads_multiline_decorators_constants_and_versioned_controllers() {
        let text = r#"
import { Controller, Get, Post } from '@nestjs/common';
const PREFIX = 'orders';
export const PATHS = { ONE: ':id' } as const;

@Controller({
  path: PREFIX,
  version: '1',
})
export class OrdersController {
  @Get()
  list() {}

  @Get(
    PATHS.ONE,
  )
  one() {}

  @Post(['a', 'b'])
  create() {}
}
"#;
        let routes = unit("src/orders.controller.ts", text).nest;
        let found: Vec<_> = routes.iter().map(|r| (r.method.as_str(), r.path.as_str(), r.handler.as_str())).collect();
        assert_eq!(found, [
            ("GET", "/orders", "OrdersController.list"),
            ("GET", "/orders/:id", "OrdersController.one"),
            ("POST", "/orders/a", "OrdersController.create"),
            ("POST", "/orders/b", "OrdersController.create"),
        ]);
    }

    #[test]
    fn express_routes_chain_and_mount_locally() {
        let text = r#"
const express = require('express');
const app = express();
const router = express.Router();
router.get('/items', list);
router.route('/items/:id').get(one).delete(remove);
app.use('/api', auth, router);
api.get('/not-a-route');
"#;
        let u = unit("app.js", text);
        let mut calls: Vec<_> = u.calls.iter().map(|c| (c.receiver.as_str(), c.method.as_str(), c.path.as_str())).collect();
        calls.sort();
        assert_eq!(calls, [("router", "DELETE", "/items/:id"), ("router", "GET", "/items"), ("router", "GET", "/items/:id")]);
        assert_eq!(u.mounts.len(), 1);
        assert_eq!(u.mounts[0].prefix, "/api");
    }

    #[test]
    fn fastify_plugins_hono_and_koa_receivers() {
        let fastify = r#"
import { FastifyInstance } from 'fastify';
export default async function users(app: FastifyInstance) {
  app.get('/users', async () => []);
  app.route({ method: ['GET', 'HEAD'], url: '/health', handler: health });
}
"#;
        let u = unit("users.ts", fastify);
        assert_eq!(u.calls.iter().map(|c| (c.method.as_str(), c.path.as_str())).collect::<Vec<_>>(),
            [("GET", "/users"), ("GET", "/health"), ("HEAD", "/health")]);
        assert!(u.exports.contains_key("default"));
        let hono = "import { Hono } from 'hono';\nconst app = new Hono().basePath('/api');\napp.get('/a', (c) => c.text('x'));\napp.route('/b', books);\nexport default app;\n";
        let u = unit("index.ts", hono);
        assert_eq!(u.receivers["app"].1, "/api");
        assert_eq!(u.calls.len(), 1);
        assert_eq!(u.mounts.len(), 0, "an unknown target is not a mount");
        let koa = "import Router from '@koa/router';\nconst router = new Router({ prefix: '/v1' });\nrouter.post('/login', login);\n";
        let u = unit("auth.ts", koa);
        assert_eq!(u.receivers["router"], (Style::Koa, "/v1".to_owned()));
        assert_eq!(u.calls[0].path, "/login");
    }
}
