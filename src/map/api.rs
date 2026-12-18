//! Evidence about declarations. No server probing, framework imports or config evaluation.
use super::{
    classify::Role,
    model::Model,
    native::{ident, lines},
    python::{Unit, argument, attr, children, text},
    scan::{Project, is_code},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handler {
    pub line: usize,
    pub definition: usize,
    pub end: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    parameters: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    response: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) security: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(super) dependencies: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    references: Vec<Reference>,
    #[serde(skip)]
    names: BTreeSet<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Reference {
    file: String,
    line: usize,
    name: String,
    kind: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Setting {
    package: String,
    file: String,
    line: usize,
    kind: String,
    value: String,
}

fn name(s: &str) -> bool {
    s.len() <= 120 && s.split('.').all(ident)
}

// Reject defaults, literal annotations, examples, expressions and arbitrary source text.
fn type_name(s: &str) -> Option<String> {
    (s.len() <= 120
        && s.starts_with(|c: char| c.is_alphabetic() || c == '_')
        && s.chars()
            .all(|c| c.is_alphanumeric() || "_., []|<>".contains(c)))
    .then(|| s.to_string())
}

pub(super) fn imported(unit: &Unit, symbol: &str) -> Option<String> {
    let (base, suffix) = symbol.split_once('.').unwrap_or((symbol, ""));
    let (module, item) = unit.imports.get(base)?;
    Some(
        [module.as_str(), item, suffix]
            .into_iter()
            .filter(|v| !v.is_empty())
            .collect::<Vec<_>>()
            .join("."),
    )
}

/// A constructed scheme is application context, not proof of enforcement.
pub(super) fn scheme_name(unit: &Unit, name: &str) -> Option<&'static str> {
    let symbol = imported(unit, name)?;
    let class = symbol.strip_prefix("fastapi.security.")?;
    Some(match class {
        "HTTPBasic" | "http.HTTPBasic" => "HTTP Basic",
        "HTTPBearer" | "http.HTTPBearer" => "HTTP Bearer",
        "HTTPDigest" | "http.HTTPDigest" => "HTTP Digest",
        "APIKeyCookie" | "api_key.APIKeyCookie" => "API key in cookie",
        "APIKeyHeader" | "api_key.APIKeyHeader" => "API key in header",
        "APIKeyQuery" | "api_key.APIKeyQuery" => "API key in query",
        "OAuth2PasswordBearer" | "oauth2.OAuth2PasswordBearer" => "OAuth2 password bearer",
        "OAuth2AuthorizationCodeBearer" | "oauth2.OAuth2AuthorizationCodeBearer" => {
            "OAuth2 authorization code"
        }
        "OpenIdConnect" | "open_id_connect.OpenIdConnect" => "OpenID Connect",
        _ => return None,
    })
}

pub(super) fn scheme(unit: &mut Unit, name: &str, line: usize) {
    if let Some(label) = scheme_name(unit, name) {
        unit.settings.push((line, "auth", label));
    }
}

pub(super) fn middleware(unit: &mut Unit, s: &str, call: Node) -> Option<()> {
    let function = call.child_by_field_name("function")?;
    if attr(s, function, "attribute")? != "add_middleware"
        || call.has_error()
        || !unit.apps.contains(attr(s, function, "object")?)
    {
        return None;
    }
    let class = children(call.child_by_field_name("arguments")?).next()?;
    let (kind, value) =
        match imported(unit, text(s, class))?.as_str() {
            "fastapi.middleware.gzip.GZipMiddleware"
            | "starlette.middleware.gzip.GZipMiddleware" => ("compression", "Gzip middleware"),
            "brotli_asgi.BrotliMiddleware" | "asgi_brotli.BrotliMiddleware" => {
                ("compression", "Brotli middleware")
            }
            "fastapi.middleware.cors.CORSMiddleware"
            | "starlette.middleware.cors.CORSMiddleware" => ("cors", "CORS middleware"),
            "slowapi.middleware.SlowAPIMiddleware" => ("rateLimit", "SlowAPI middleware"),
            _ => return None,
        };
    unit.settings
        .push((call.start_position().row + 1, kind, value));
    Some(())
}

pub(super) fn inspect_calls(unit: &Unit, s: &str, node: Node, result: &mut Handler, signature: bool) {
    let mut stack = vec![node];
    while let Some(n) = stack.pop() {
        if n.has_error()
            || matches!(
                n.kind(),
                "function_definition" | "class_definition" | "lambda"
            )
        {
            continue;
        }
        if n.kind() == "call"
            && let Some(symbol) = attr(s, n, "function").filter(|v| name(v))
        {
            if signature {
                let Some(import) = imported(unit, symbol) else {
                    continue;
                };
                let Some(dep) = argument(s, n, "dependency").or_else(|| {
                    n.child_by_field_name("arguments")
                        .and_then(|a| children(a).next())
                }) else {
                    continue;
                };
                let group = match import.as_str() {
                    "fastapi.Security" | "fastapi.param_functions.Security" => &mut result.security,
                    "fastapi.Depends" | "fastapi.param_functions.Depends" => {
                        &mut result.dependencies
                    }
                    _ => continue,
                };
                if name(text(s, dep)) {
                    let dep = text(s, dep);
                    if !group.iter().any(|e| e == dep) {
                        group.push(dep.into());
                    }
                    result.names.insert(("Dependency".into(), dep.into()));
                } else if let Some(scheme) = attr(s, dep, "function")
                    .and_then(|callee| scheme_name(unit, callee))
                    && !result.security.iter().any(|e| e == scheme)
                {
                    result.security.push(scheme.into());
                }
            } else if result.names.len() < 64 {
                result.names.insert(("Call".into(), symbol.into()));
            }
        }
        stack.extend(children(n));
    }
}

pub(super) fn handler(
    unit: &Unit,
    s: &str,
    decorator: Node,
    framework_call: Option<Node>,
    function: Node,
) -> Handler {
    let mut result = Handler {
        line: decorator.start_position().row + 1,
        definition: function.start_position().row + 1,
        end: function.end_position().row + 1,
        ..Handler::default()
    };
    if let Some(params) = function.child_by_field_name("parameters") {
        for p in children(params).take(48) {
            let id = attr(s, p, "name").or_else(|| {
                if p.kind() == "identifier" {
                    Some(text(s, p))
                } else {
                    p.named_child(0).map(|d| text(s, d))
                }
            });
            let Some(id) =
                id.filter(|v| ident(v) && v.len() <= 80 && !matches!(*v, "self" | "cls"))
            else {
                continue;
            };
            let parameter = if let Some(ty) = attr(s, p, "type").and_then(type_name) {
                if name(&ty) {
                    result.names.insert(("Parameter type".into(), ty.clone()));
                }
                format!("{id}: {ty}")
            } else {
                id.to_owned()
            };
            result.parameters.push(parameter);
        }
        inspect_calls(unit, s, params, &mut result, true);
    }
    // A wrapper can reuse a keyword without forwarding it to the framework.
    result.response = framework_call
        .and_then(|call| argument(s, call, "response_model"))
        .map(|n| text(s, n))
        .or_else(|| attr(s, function, "return_type"))
        .and_then(type_name);
    if let Some(ty) = &result.response
        && name(ty)
    {
        result.names.insert(("Response type".into(), ty.clone()));
    }
    if let Some(deps) = framework_call.and_then(|call| argument(s, call, "dependencies")) {
        inspect_calls(unit, s, deps, &mut result, true);
    }
    if let Some(body) = function.child_by_field_name("body") {
        inspect_calls(unit, s, body, &mut result, false);
    }
    result
}

/// First scan only. Offer counts by directory, never paths of requests,
/// symbol names, handler bodies, middleware arguments or individual routes.
pub(super) fn setup_signals(project: &Project) -> BTreeMap<String, BTreeMap<&'static str, usize>> {
    let mut signals = BTreeMap::<String, BTreeMap<_, usize>>::new();
    let mut add = |file: &str, kind, n| {
        if n > 0 {
            *signals
                .entry(file.into())
                .or_default()
                .entry(kind)
                .or_default() += n;
        }
    };
    for (file, unit) in &project.python {
        if project.roles.get(file) != Some(&Role::Source) {
            continue;
        }
        add(file, "handlers", unit.endpoints.len());
        add(file, "routerMounts", unit.mounts.len());
        add(file, "settings", unit.settings.len());
        for endpoint in &unit.endpoints {
            let h = &endpoint.details;
            add(file, "securityDeclarations", h.security.len());
            for (kind, name) in &h.names {
                let signal = match kind.as_str() {
                    "Parameter type" | "Response type" => "signatureTypes",
                    "Dependency" if h.security.contains(name) => "securityProviders",
                    "Dependency" => "injectedProviders",
                    _ => continue,
                };
                if let Some(resolved) = unit.resolve(project, file, name)
                    && let Some((target, _)) = resolved.rsplit_once('#')
                    && target != file
                {
                    add(target, signal, 1);
                }
            }
        }
    }
    for (file, body) in project.code_files() {
        if matches!(file.rsplit('.').next(), Some("ts" | "js" | "tsx" | "jsx"))
            && project.roles.get(file) == Some(&Role::Source)
        {
            add(
                file,
                "handlers",
                super::routes::scan(project, file, body).len(),
            );
            directives(file, body, |_, _, _| add(file, "settings", 1));
        }
    }
    signals
}

pub(super) fn proxy(file: &str) -> bool {
    let base = file.rsplit('/').next().unwrap_or(file);
    base == "Caddyfile"
        || base == "nginx.conf"
        || (base.ends_with(".conf")
            && (base.starts_with("nginx-") || file.split('/').any(|p| p == "nginx")))
}

fn directives(file: &str, body: &str, mut emit: impl FnMut(usize, &str, &str)) {
    if proxy(file) {
        let caddy = file.ends_with("Caddyfile");
        for (i, line) in body.lines().enumerate() {
            let clean = line.split('#').next().unwrap_or_default().trim();
            if !caddy && !clean.ends_with(';') {
                continue;
            }
            let tokens: Vec<_> = clean.trim_end_matches(';').split_whitespace().collect();
            match tokens.as_slice() {
                ["gzip", "on"] if !caddy => emit(i + 1, "compression", "Gzip · Nginx"),
                ["brotli", "on"] if !caddy => emit(i + 1, "compression", "Brotli · Nginx"),
                ["http2", "on"] if !caddy => emit(i + 1, "protocol", "HTTP/2 · Nginx"),
                ["limit_req", ..] if !caddy => emit(i + 1, "rateLimit", "limit_req · Nginx"),
                ["listen", rest @ ..] if !caddy => {
                    if rest.contains(&"http2") {
                        emit(i + 1, "protocol", "HTTP/2 · Nginx");
                    }
                    if rest.contains(&"quic") {
                        emit(i + 1, "protocol", "QUIC listener · Nginx");
                    }
                }
                ["encode", rest @ ..] if caddy => {
                    for codec in rest
                        .iter()
                        .filter(|c| matches!(**c, "gzip" | "zstd" | "br"))
                    {
                        emit(i + 1, "compression", &format!("{codec} · Caddy"));
                    }
                }
                ["protocols", rest @ ..] if caddy => {
                    for (token, value) in [("h1", "HTTP/1.1"), ("h2", "HTTP/2"), ("h3", "HTTP/3")] {
                        if rest.contains(&token) {
                            emit(i + 1, "protocol", &format!("{value} · Caddy"));
                        }
                    }
                }
                _ => {}
            }
        }
    } else if is_code(file) && (body.contains("NestFactory.create(") || body.contains("express()"))
    {
        let mut apps = BTreeSet::new();
        for (line, code) in lines(body, false) {
            if let Some((id, init)) = code.strip_prefix("const ").and_then(|v| v.split_once('='))
                && ident(id.trim())
                && (init.trim().starts_with("await NestFactory.create(")
                    || init.trim().starts_with("express()"))
            {
                apps.insert(id.trim());
            }
            if let Some(args) = code.strip_prefix("SwaggerModule.setup(")
                && let Some(application) = args.split(',').nth(1)
                && apps.contains(application.trim())
            {
                emit(line, "openapi", "Swagger setup · NestJS");
            }
            if let Some((id, rest)) = code.split_once('.')
                && apps.contains(id)
            {
                if rest.starts_with("enableCors(") || rest.starts_with("use(cors(") {
                    emit(line, "cors", "CORS registration");
                }
                if rest.starts_with("use(compression(") {
                    emit(line, "compression", "Compression middleware");
                }
                if rest.starts_with("use(rateLimit(") {
                    emit(line, "rateLimit", "Rate limit middleware");
                }
            }
        }
    }
}

// Only extend a simple method declaration across a balanced block. If
// literals or ambiguous syntax could change the result, keep its line alone.
fn block_end(body: &[&str], start: usize) -> Option<usize> {
    let mut depth = 1usize;
    for (offset, line) in body.iter().skip(start).take(256).enumerate() {
        let line = line.trim();
        if line.starts_with("//") {
            continue;
        }
        let mut quote = None;
        let mut chars = line.chars();
        while let Some(c) = chars.next() {
            if let Some(q) = quote {
                if c == '\\' {
                    chars.next()?;
                } else if c == q {
                    quote = None;
                }
                continue;
            }
            match c {
                '\'' | '"' => quote = Some(c),
                '/' | '`' => return None,
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(start + offset + 1);
                    }
                }
                _ => {}
            }
        }
        if quote.is_some() {
            return None;
        }
    }
    None
}

fn typescript(body: &[&str], line: usize) -> Handler {
    let mut h = Handler {
        line,
        definition: line,
        end: line,
        ..Handler::default()
    };
    let decorators = body[..line - 1]
        .iter()
        .rev()
        .take(12)
        .take_while(|code| code.trim_start().starts_with('@'))
        .count();
    for (offset, code) in body
        .iter()
        .skip(line - 1 - decorators)
        .take(12 + decorators)
        .enumerate()
    {
        let code = code.trim();
        if let Some(guards) = code
            .strip_prefix("@UseGuards(")
            .and_then(|s| s.strip_suffix(')'))
        {
            h.security.extend(
                guards
                    .split(',')
                    .map(str::trim)
                    .filter(|s| name(s))
                    .map(String::from),
            );
        }
        if code.starts_with('@') || code.is_empty() {
            continue;
        }
        h.definition = line + offset - decorators;
        h.end = h.definition;
        let declaration = code.split_once('{').map_or(code, |(decl, _)| decl);
        let Some((_, args)) = declaration.split_once('(') else {
            break;
        };
        let Some((params, tail)) = args.rsplit_once(')') else {
            break;
        };
        if code.ends_with('{') && !declaration.trim_end().ends_with(':') {
            h.end = block_end(body, h.definition).unwrap_or(h.definition);
        }
        for param in params.split(',').take(32) {
            let clean = param.rsplit(')').next().unwrap_or(param).trim();
            if let Some((id, ty)) = clean.split_once(':')
                && ident(id.trim())
                && let Some(ty) = type_name(ty.trim())
            {
                h.parameters.push(format!("{}: {ty}", id.trim()));
            }
        }
        h.response = tail
            .trim()
            .strip_prefix(':')
            .and_then(|s| type_name(s.trim_end_matches("=>").trim()));
        break;
    }
    h
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    if model.routes.is_empty() {
        return;
    }
    let mut declarations = BTreeMap::<&str, BTreeSet<usize>>::new();
    let mut sources = BTreeSet::new();
    for r in &model.routes {
        if let Some(area) = project.config.api.domain(project, &r.file) {
            model.api_domains.insert(r.file.clone(), area.into());
        }
        if !project.config.api.empty() {
            sources.insert(r.file.as_str());
        }
        if let Some(line) = r.line.filter(|n| *n > 0) {
            declarations.entry(&r.file).or_default().insert(line);
        }
    }
    // A file can still exist after its last handler moved elsewhere.
    if !model.api_domains.is_empty() {
        let paths: BTreeSet<_> = sources.into_iter().flat_map(super::classify::ancestors).collect();
        model.api_domains.retain(|_, target| paths.contains(target.as_str()));
    }
    for (file, body) in &project.texts {
        if project.roles.get(file) == Some(&Role::Test) {
            continue;
        }
        let mut emit = |line: usize, kind: &str, value: &str| {
            model.api_settings.push(Setting {
                package: project.owner(file).into(),
                file: file.clone(),
                line,
                kind: kind.into(),
                value: value.into(),
            });
        };
        let lines = declarations.get(file.as_str());
        if let Some(unit) = project.python.get(file) {
            for &(line, kind, value) in &unit.settings {
                emit(line, kind, value);
            }
            let Some(lines) = lines else { continue };
            // Handler metadata is addressed by file and line. A registry loop
            // may bind several different callbacks at that same location.
            let mut callbacks = BTreeMap::new();
            let mut seen = BTreeSet::new();
            for e in &unit.endpoints {
                if callbacks
                    .insert(e.line, &e.handler)
                    .is_some_and(|prev| prev != &e.handler)
                {
                    seen.insert(e.line);
                }
            }
            for e in &unit.endpoints {
                if !lines.contains(&e.line) || !seen.insert(e.line) {
                    continue;
                }
                let mut h = e.details.clone();
                for (kind, symbol) in std::mem::take(&mut h.names) {
                    let Some(resolved) = unit.resolve(project, file, &symbol) else {
                        continue;
                    };
                    let Some((target, id)) = resolved.rsplit_once('#') else {
                        continue;
                    };
                    if target == file {
                        continue;
                    }
                    let Some(symbols) = model.symbols.get(target) else {
                        continue;
                    };
                    let mut matches = symbols.iter().filter(|def| def.name == id);
                    if let Some(def) = matches.next()
                        && matches.next().is_none()
                    {
                        h.references.push(Reference {
                            file: target.into(),
                            line: def.line,
                            name: id.into(),
                            kind,
                        });
                    }
                }
                model.api_handlers.entry(file.clone()).or_default().push(h);
            }
        } else {
            directives(file, body, &mut emit);
            if is_code(file)
                && let Some(lines) = lines
            {
                let body: Vec<_> = body.lines().collect();
                for &line in lines {
                    if line <= body.len() {
                        model
                            .api_handlers
                            .entry(file.clone())
                            .or_default()
                            .push(typescript(&body, line));
                    }
                }
            }
        }
    }
}
