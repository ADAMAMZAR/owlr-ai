//! Mermaid diagrams of a model: architecture, data (ER) and pages.

use super::model::Model;
use std::{collections::BTreeMap, fmt::Write as _};

const VIEWS: &[&str] = &["architecture", "data", "pages"];

/// Accepts `all` or one of the diagram views, so a caller can reject a typo
/// before building the model.
pub fn check_view(view: &str) -> Result<(), String> {
    if view == "all" || VIEWS.contains(&view) {
        return Ok(());
    }
    Err(unknown_view(view))
}

fn unknown_view(view: &str) -> String {
    format!("unknown view {view}: expected all, {}", VIEWS.join(", "))
}

pub fn render(model: &Model, view: &str) -> Result<String, String> {
    match view {
        "architecture" => Ok(architecture(model)),
        "data" => Ok(data(model)),
        "pages" => Ok(pages(model)),
        "all" => {
            let mut out = format!("# {}\n", if model.root.is_empty() { "Project map" } else { &model.root });
            for (title, view) in [("Architecture", "architecture"), ("Data", "data"), ("Pages", "pages")] {
                let _ = write!(out, "\n## {title}\n\n```mermaid\n{}```\n", render(model, view)?);
            }
            Ok(out)
        }
        _ => Err(unknown_view(view)),
    }
}

/// Injective node id: ASCII alphanumerics stay as they are and every other
/// byte (including `_`) becomes `_` plus two lowercase hex digits, so texts
/// that differ only in punctuation never share a node.
fn id(text: &str) -> String {
    let mut id = String::from("n_");
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() {
            id.push(byte as char);
        } else {
            let _ = write!(id, "_{byte:02x}");
        }
    }
    id
}

fn label(text: &str) -> String {
    text.replace('"', "#quot;")
}

fn architecture(model: &Model) -> String {
    let mut out = String::from("flowchart LR\n");
    let mut groups: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for module in model.modules.keys() {
        let package = model.module_packages.get(module).map(String::as_str)
            .unwrap_or_else(|| module.split_once('/').map_or(module.as_str(), |(p, _)| p));
        groups.entry(package).or_default().push(module);
    }
    for (package, modules) in &groups {
        let title = if package.is_empty() { model.root.as_str() } else { *package };
        let _ = writeln!(out, "  subgraph {}[\"{}\"]", id(&format!("pkg\0{package}")), label(title));
        for module in modules {
            let _ = writeln!(out, "    {}[\"{}\"]", id(module), label(module));
        }
        out.push_str("  end\n");
    }
    if model.modules.values().any(|d| d.contains("database")) {
        let _ = writeln!(out, "  {}[(\"database\")]", id("database"));
    }
    for (module, dependencies) in &model.modules {
        for dependency in dependencies {
            if dependency == "database" {
                let _ = writeln!(out, "  {} --> {}", id(module), id("database"));
            } else if let Some(server) = dependency.strip_suffix(" (HTTP)") {
                let _ = writeln!(out, "  {} -. HTTP .-> {}", id(module), id(&format!("pkg\0{server}")));
            } else {
                let _ = writeln!(out, "  {} --> {}", id(module), id(dependency));
            }
        }
    }
    out
}

fn data(model: &Model) -> String {
    // Table names are entity names when they are plain identifiers, as
    // schema names almost always are. A plain name that starts with the
    // id() prefix is encoded too: id() output always starts with `n_`,
    // so encoded names can never collide with a passed-through name, and
    // a real table called e.g. `n_order_2ditems` stays distinct from the
    // encoding of `order-items`. The same closure names declarations
    // and both ends of every relationship.
    let entity = |name: &str| -> String {
        let plain = !name.starts_with("n_")
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        if plain { name.to_string() } else { id(name) }
    };
    let mut out = String::from("erDiagram
");
    for (name, table) in &model.tables {
        let _ = writeln!(out, "  {} {{", entity(name));
        for column in &table.columns {
            let ty: String = column.ty.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
            let _ = writeln!(out, "    {ty} {}{}", column.name, if column.optional { " \"optional\"" } else { "" });
        }
        out.push_str("  }
");
    }
    for relation in &model.relations {
        let (Some((from, column)), Some((to, _))) = (relation.from.split_once('.'), relation.to.split_once('.')) else {
            continue;
        };
        let _ = writeln!(out, "  {} }}o--|| {} : \"{}\"", entity(from), entity(to), label(column));
    }
    out
}

fn pages(model: &Model) -> String {
    let mut out = String::from("flowchart LR\n");
    let scoped = |package: &str, path: &str| {
        if package.is_empty() { id(path) } else { id(&format!("{package}\0{path}")) }
    };
    let mut layouts = std::collections::BTreeSet::new();
    for page in &model.pages {
        let _ = writeln!(out, "  {}[\"{}{}\"]", scoped(&page.package, &page.path), label(&page.package), label(&page.path));
    }
    for nav in &model.navigation {
        if nav.from.starts_with("layout") {
            layouts.insert((&nav.package, &nav.from));
        }
        let _ = writeln!(out, "  {} --> {}", scoped(&nav.package, &nav.from), scoped(&nav.package, &nav.to));
    }
    for (package, from) in layouts {
        let _ = writeln!(out, "  {}{{{{\"layout (every page)\"}}}}", scoped(package, from));
    }
    for finding in model.findings.iter().filter(|f| f.kind == "orphan-page") {
        if let Some(page) = model.pages.iter().find(|p| p.subject() == finding.subject) {
            let _ = writeln!(out, "  style {} stroke-dasharray: 5 5", scoped(&page.package, &page.path));
        }
    }
    out
}
