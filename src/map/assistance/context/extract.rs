//! Project selected context into short excerpts. No arbitrary ranges, manifest
//! values, function bodies, string literals or configurable patterns.
use super::{BTreeSet, Value, json, native, sensitive, symbol};

pub(super) fn document_name(base: &str) -> bool {
    matches!(
        base.to_ascii_lowercase().as_str(),
        "readme"
            | "readme.md"
            | "readme.rst"
            | "architecture.md"
            | "architecture.rst"
            | "overview.md"
            | "design.md"
            | "components.md"
    )
}

pub(super) fn documentation(body: &str) -> Value {
    let mut excerpts = vec![];
    let mut fenced = false;
    let mut hidden = false;
    for line in body.lines().take(500) {
        let line = line.trim();
        if line.starts_with("~~~") || line.starts_with("```") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        if line.starts_with('#') {
            hidden = sensitive(line);
        }
        let line = line.trim_start_matches(['#', '-', '*', ' ']);
        if hidden
            || !(4..=160).contains(&line.len())
            || sensitive(line)
            || line.split_whitespace().any(|w| w.len() > 28)
            || !line
                .chars()
                .all(|c| c.is_alphabetic() || " -.,()".contains(c))
        {
            continue;
        }
        let lower = line.to_lowercase();
        if [
            "architecture",
            "architectur",
            "architett",
            "module",
            "modul",
            "client",
            "server",
            "frontend",
            "backend",
            "web app",
            "service",
            "serviz",
            "workflow",
            "storage",
            "database",
            "repository",
            "command",
            "router",
            "worker",
            "mobile",
            "api ",
            "applicat",
            "applicaz",
            "interface",
            "cli ",
        ]
        .iter()
        .any(|word| lower.contains(word))
        {
            excerpts.push(line);
            if excerpts.len() == 5 {
                break;
            }
        }
    }
    if excerpts.is_empty() {
        Value::Null
    } else {
        json!({"excerpts":excerpts})
    }
}

fn package(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 48
        && !sensitive(value)
        && value.as_bytes()[0].is_ascii_alphabetic()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

pub(super) fn dependencies(base: &str, body: &str) -> Value {
    let names: BTreeSet<String> = crate::map::manifests::dependencies(base, body)
        .into_iter()
        .map(|d| d.name)
        .filter(|name| {
            package(name)
                || name.len() <= 120
                    && !sensitive(name)
                    && name.split(['/', '@']).filter(|p| !p.is_empty()).all(|p| package(p) || p.contains('.'))
        })
        .collect();
    if names.is_empty() {
        Value::Null
    } else {
        json!({"count":names.len(),"packages":names.into_iter().take(40).collect::<Vec<_>>()})
    }
}

// Project calls to their line, receiver and operation. Do not copy free-form
// arguments, literals, comments or code as instructions.
pub(super) fn implementation(file: &str, body: &str) -> Option<(&'static str, Value)> {
    let body = &body[..body.floor_char_boundary((128 * 1024).min(body.len()))];
    let kind = if body.contains(".bpmn") || body.contains(".dmn") {
        "workflow"
    } else if body.contains("GoRoute")
        || body.contains("FFRoute")
        || body.contains("pushNamed")
        || body.contains("Navigator.")
    {
        "navigation"
    } else if body.contains("argparse") || body.contains("commander") || body.contains("clap") {
        "commands"
    } else if body.contains("Controller(")
        || body.contains("Router(")
        || body.contains("FastAPI(")
        || body.contains("websocket")
        || body.contains("add_api_route")
        || body.contains("include_router")
    {
        "inspectCalls"
    } else if body.contains("MongoClient")
        || body.contains("Cluster(")
        || body.contains("Redis(")
        || body.contains("DataSource(")
    {
        "storageCalls"
    } else {
        return None;
    };
    let mut samples = vec![];
    for (n, line) in native::lines(body, file.ends_with(".py")).take(4000) {
        if line.len() > 512 || sensitive(line) {
            continue;
        }
        let prefix = line.split(['"', '\'', '#', '/', '`']).next()?;
        let Some((head, _)) = prefix.split_once('(') else {
            continue;
        };
        let target = head.rsplit([' ', '=', '@', ':']).next()?;
        if target.len() > 80 || !target.split('.').all(symbol) {
            continue;
        }
        let lower = target.to_ascii_lowercase();
        if ![
            "route",
            "router",
            "mount",
            "register",
            "include",
            "command",
            "controller",
            "parser",
            "navigator",
            "page",
            "screen",
            "socket",
            "client",
            "cluster",
            "redis",
            "connect",
            "database",
            "datasource",
            "deploy",
            "workflow",
            "fastapi",
        ]
        .iter()
        .any(|word| lower.contains(word))
            && !line.contains(".bpmn")
            && !line.contains(".dmn")
        {
            continue;
        }
        samples.push((n, target));
        if samples.len() == 8 {
            break;
        }
    }
    (!samples.is_empty()).then(|| (kind, json!({"calls":samples})))
}

/// Packages a source file imports, by name only. Relative imports and
/// anything that is not a plain package name stay out.
fn packages(file: &str, body: &str) -> BTreeSet<String> {
    let mut found = BTreeSet::new();
    let mut add = |name: &str| {
        let name = name.trim();
        if !name.is_empty() && name.len() <= 80 && !name.starts_with('.') && !sensitive(name)
            && name.split(['/', '@', '.', ':', '-']).filter(|p| !p.is_empty()).all(symbol)
        {
            found.insert(name.to_owned());
        }
    };
    let extension = file.rsplit('.').next().unwrap_or("");
    match extension {
        "go" => {
            let mut block = false;
            for line in body.lines().take(200) {
                let line = line.trim();
                block = (block || line.starts_with("import (")) && line != ")";
                if (block || line.starts_with("import ")) && let Some(path) = line.split('"').nth(1) {
                    add(path);
                }
            }
        }
        "java" | "kt" => body.lines().take(300).filter_map(|l| l.trim().strip_prefix("import ")).for_each(|l| {
            let path = l.trim_start_matches("static ").trim_end_matches(';');
            add(&path.split('.').take(3).collect::<Vec<_>>().join("."));
        }),
        "rs" => body.lines().take(300).filter_map(|l| l.trim().strip_prefix("use ")).for_each(|l| {
            add(l.split("::").next().unwrap_or(""));
        }),
        "dart" => body.lines().take(300).filter_map(|l| l.split("'package:").nth(1)).for_each(|l| {
            add(l.split('/').next().unwrap_or(""));
        }),
        "py" => body.lines().take(300).for_each(|l| {
            let l = l.trim();
            let module = l.strip_prefix("from ").or_else(|| l.strip_prefix("import ")).and_then(|r| r.split_whitespace().next());
            if let Some(module) = module {
                add(module.split('.').next().unwrap_or(""));
            }
        }),
        _ => crate::map::scan::import_specifiers(body).into_iter().for_each(|s| {
            // A scoped package keeps its scope. A subpath is not a package.
            let mut parts = s.splitn(3, '/');
            let first = parts.next().unwrap_or("");
            let name = if first.starts_with('@') { format!("{first}/{}", parts.next().unwrap_or("")) } else { first.to_owned() };
            add(&name);
        }),
    }
    found
}

/// The shape of a source file that declares routes: its styles, the packages
/// it imports, decorator names and receiver.method calls. No literals.
pub(super) fn outline(file: &str, body: &str, styles: &[(&'static str, usize)]) -> Value {
    if styles.is_empty() {
        return Value::Null;
    }
    let mut decorators = BTreeSet::new();
    let mut calls = BTreeSet::new();
    let ident = |s: &str| s.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$').count();
    for line in body.lines().take(2000) {
        let line = line.trim_start();
        // Decorators and annotations open their line. An `@` elsewhere is
        // usually part of a string, such as a scoped package.
        if let Some(part) = line.strip_prefix('@') {
            let name = &part[..ident(part)];
            if decorators.len() < 16 && symbol(name) && name.starts_with(|c: char| c.is_ascii_alphabetic()) {
                decorators.insert(name);
            }
        }
        let bytes = line.as_bytes();
        for (dot, _) in line.match_indices('.') {
            let before = &line[..dot];
            let start = before.len() - before.chars().rev().take_while(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$').count();
            let receiver = &before[start..];
            let after = &line[dot + 1..];
            let method = &after[..ident(after)];
            let open = dot + 1 + method.len();
            if calls.len() < 16 && bytes.get(open) == Some(&b'(') && symbol(receiver) && symbol(method)
                && !receiver.is_empty() && receiver.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_' || c == '$')
                && method.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
                && ROUTE_WORDS.contains(&method.to_ascii_lowercase().as_str())
            {
                calls.insert(format!("{receiver}.{method}"));
            }
        }
    }
    let styles: std::collections::BTreeMap<_, _> = styles.iter().copied().collect();
    json!({"styles":styles,"packages":packages(file, body).into_iter().take(24).collect::<Vec<_>>(),
        "decorators":decorators,"calls":calls})
}

const ROUTE_WORDS: &[&str] = &[
    "get", "post", "put", "patch", "delete", "all", "head", "options", "any", "use", "route",
    "register", "mount", "handle", "handlefunc", "group", "resource", "service", "include_router",
    "add_api_route", "add_url_rule", "nest", "merge", "scope", "to",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn outlines_name_shapes_without_literals() {
        let nest = "import { Controller, Get } from '@nestjs/common';\nimport { x } from './local';\n@Controller('private-orders')\nexport class Orders {\n  @Get(':id')\n  find() { return this.service.find(); }\n}\n";
        let value = outline("src/orders.controller.ts", nest, &[("nest", 1)]);
        assert_eq!(value["styles"]["nest"], 1);
        assert_eq!(value["packages"], json!(["@nestjs/common"]));
        assert_eq!(value["decorators"], json!(["Controller", "Get"]));
        assert!(!value.to_string().contains("private") && !value.to_string().contains("local"));
        let go = "package main\nimport (\n  \"net/http\"\n  \"github.com/gin-gonic/gin\"\n)\nfunc main() { r := gin.Default(); r.GET(\"/secret-path\", h); v1 := r.Group(\"/v1\") }\n";
        let value = outline("main.go", go, &[("gin", 1)]);
        assert_eq!(value["packages"], json!(["github.com/gin-gonic/gin", "net/http"]));
        assert_eq!(value["calls"], json!(["r.GET", "r.Group"]));
        assert!(!value.to_string().contains("secret") && !value.to_string().contains("/v1"));
        assert!(outline("a.ts", nest, &[]).is_null());
    }
}
