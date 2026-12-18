//! Resolve literal Dart and Python imports against the inventory, without
//! executing a package manager or looking beyond the project root.
use super::{
    evidence::{Evidence, Relation, Symbol},
    model::Model,
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};

fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.into()
    } else {
        format!("{dir}/{name}")
    }
}

fn parent(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(dir, _)| dir)
}

pub(super) fn python_target(project: &Project, file: &str, module: &str) -> Option<String> {
    let relative = module.bytes().take_while(|b| *b == b'.').count();
    let name = &module[relative..];
    if name.is_empty() || !name.split('.').all(ident) {
        return None;
    }
    let mut bases = BTreeSet::new();
    if relative != 0 {
        let mut dir = parent(file);
        for _ in 1..relative {
            if dir.is_empty() {
                return None;
            }
            dir = parent(dir);
        }
        bases.insert(dir.to_owned());
    } else {
        let root = project
            .package_of(file)
            .map_or_else(|| project.owner(file), |p| &p.dir);
        bases.extend([root.to_owned(), join(root, "src")]);
    }
    let mut targets = BTreeSet::new();
    for dir in bases {
        let path = join(&dir, &name.replace('.', "/"));
        for suffix in [".py", "/__init__.py"] {
            let path = format!("{path}{suffix}");
            if project.files.contains(&path) {
                targets.insert(path);
            }
        }
    }
    if targets.len() == 1 {
        targets.pop_first()
    } else {
        None
    }
}

fn python_import(project: &Project, file: &str, line: &str) -> Vec<String> {
    if let Some(list) = line.strip_prefix("import ") {
        return list
            .split(',')
            .filter_map(|s| python_target(project, file, s.split_whitespace().next()?))
            .collect();
    }
    let Some((module, names)) = line
        .strip_prefix("from ")
        .and_then(|s| s.split_once(" import "))
    else {
        return vec![];
    };
    let names = names
        .trim_matches(['(', ')'])
        .split(',')
        .filter_map(|s| s.split_whitespace().next());
    python_from(project, file, module, names)
}

fn python_from<'a>(
    project: &Project,
    file: &str,
    module: &str,
    names: impl Iterator<Item = &'a str>,
) -> Vec<String> {
    let mut targets = Vec::new();
    if let Some(target) = python_target(project, file, module) {
        let package = target.ends_with("/__init__.py");
        targets.push(target);
        if !package {
            return targets;
        }
    }
    let sep = if module.ends_with('.') { "" } else { "." };
    for name in names {
        if let Some(path) = python_target(project, file, &format!("{module}{sep}{name}")) {
            targets.push(path);
        }
    }
    targets
}

pub(super) fn dart_target(project: &Project, file: &str, spec: &str) -> Option<String> {
    if !spec.ends_with(".dart") || spec.contains(['$', '\\']) || spec.starts_with('/') {
        return None;
    }
    let target = if let Some(local) = spec.strip_prefix("package:") {
        let (package, path) = local.split_once('/')?;
        let root = project.dart_packages.get(package)?.as_ref()?;
        if !super::config::safe_path(path) {
            return None;
        }
        join(root, &format!("lib/{path}"))
    } else {
        let mut pieces: Vec<_> = file.split('/').collect();
        pieces.pop();
        for part in spec.split('/') {
            match part {
                "." => {}
                ".." => {
                    pieces.pop()?;
                }
                "" => return None,
                _ => pieces.push(part),
            }
        }
        pieces.join("/")
    };
    project.files.contains(&target).then_some(target)
}

pub fn ident(name: &str) -> bool {
    name.starts_with(|c: char| c.is_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_alphanumeric() || c == '_')
}

pub fn quoted(text: &str) -> Option<&str> {
    let text = text.trim_start();
    let quote = text.chars().next().filter(|q| matches!(q, '\'' | '"'))?;
    let value = text[1..].split_once(quote)?.0;
    (!value.contains('\\')).then_some(value)
}

/// Drop comment-only lines and multiline literal bodies before matching
/// declarations. The scanners deliberately support a conservative subset.
pub fn lines(text: &str, python: bool) -> impl Iterator<Item = (usize, &str)> {
    let mut end: Option<&str> = None;
    text.lines().enumerate().filter_map(move |(i, line)| {
        let line = line.trim();
        if let Some(close) = end {
            if line.contains(close) {
                end = None;
            }
            return None;
        }
        if line.is_empty() || line.starts_with(if python { "#" } else { "//" }) {
            return None;
        }
        if !python && line.starts_with("/*") {
            if !line.contains("*/") {
                end = Some("*/");
            }
            return None;
        }
        for delimiter in ["\"\"\"", "'''"] {
            if line.matches(delimiter).count() % 2 == 1 {
                end = Some(delimiter);
                return None;
            }
        }
        Some((i + 1, line))
    })
}

pub fn scan(project: &Project, model: &mut Model, evidence: &mut Evidence) {
    for (file, text) in &project.texts {
        let python = file.ends_with(".py");
        let dart = file.ends_with(".dart");
        if !python && !dart {
            continue;
        }
        model
            .sources
            .insert(if python { "python" } else { "dart" }.into());
        let mut symbols = Vec::new();
        if let Some(unit) = project.python.get(file) {
            for (line, module, names) in &unit.multiline {
                for target in python_from(project, file, module, names.iter().map(String::as_str)) {
                    evidence.record(
                        file,
                        &target,
                        Relation::Import,
                        "python",
                        Some(*line),
                        false,
                    );
                }
            }
        }
        for (n, line) in lines(text, python) {
            if python {
                for target in python_import(project, file, line) {
                    evidence.record(file, &target, Relation::Import, "python", Some(n), false);
                }
            } else {
                for (prefix, kind) in [
                    ("import ", Relation::Import),
                    ("export ", Relation::Export),
                    ("part ", Relation::Part),
                ] {
                    if let Some(spec) = line.strip_prefix(prefix).and_then(quoted)
                        && !line.contains(" if ")
                        && let Some(target) = dart_target(project, file, spec)
                    {
                        evidence.record(file, &target, kind, "dart", Some(n), false);
                    }
                }
            }
            let declaration = line
                .strip_prefix("async ")
                .or_else(|| line.strip_prefix("abstract "))
                .unwrap_or(line);
            let symbol = declaration
                .strip_prefix("class ")
                .map(|rest| ("class", rest))
                .or_else(|| {
                    declaration
                        .strip_prefix("def ")
                        .map(|rest| ("function", rest))
                })
                .or_else(|| {
                    declaration
                        .strip_prefix("void ")
                        .map(|rest| ("function", rest))
                });
            if let Some((kind, rest)) = symbol {
                let name = rest.split([' ', '(', ':', '{', '<']).next().unwrap_or("");
                if ident(name) {
                    symbols.push(Symbol {
                        name: name.into(),
                        line: n,
                        kind: kind.into(),
                    });
                }
            }
        }
        if !symbols.is_empty() {
            model.symbols.insert(file.clone(), symbols);
        }
    }
}

pub type Packages = BTreeMap<String, Option<String>>;

pub fn register_package(packages: &mut Packages, dir: &str, manifest: &str) {
    if let Some(name) = manifest.lines().find_map(|s| s.strip_prefix("name:")) {
        let name = name
            .split('#')
            .next()
            .unwrap_or("")
            .trim()
            .trim_matches(['\'', '"']);
        if ident(name) {
            packages
                .entry(name.into())
                .and_modify(|p| *p = None)
                .or_insert_with(|| Some(dir.into()));
        }
    }
}
