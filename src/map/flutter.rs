//! Resolve a small static subset of Flutter registries. A dynamic expression,
//! ambiguous class or unknown parent can never produce a navigation edge.
mod wrappers;
use super::{
    model::{Model, Navigation, Page},
    native::quoted,
    registrations::{Hint, Kind},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};
use wrappers::Factories;

fn literal(value: &str) -> Option<&str> {
    quoted(value).filter(|s| !s.contains(['$', '\\']) && s.len() + 2 == value.len())
}

fn field<'a>(body: &[&'a str], key: &str) -> Option<Vec<&'a str>> {
    let mut depth = 0i32;
    let mut start = None;
    for (i, &token) in body.iter().enumerate() {
        if depth == 0 && token == key && body.get(i + 1) == Some(&":") {
            start = Some(i + 2);
        }
        if depth == 0
            && token == ","
            && let Some(s) = start
        {
            return Some(body[s..i].to_vec());
        }
        match token {
            "(" | "{" | "[" => depth += 1,
            ")" | "}" | "]" => depth -= 1,
            _ => {}
        }
    }
    start.map(|s| body[s..].to_vec())
}

#[derive(Default)]
struct Registry<'a> {
    visible: BTreeSet<String>,
    exports: BTreeMap<String, Vec<String>>,
    classes: BTreeMap<&'a str, BTreeSet<&'a str>>,
    values: BTreeMap<(&'a str, &'a str), BTreeSet<&'a str>>,
    routes: BTreeMap<String, BTreeSet<(&'a str, &'a str)>>,
    reviewed: BTreeMap<String, BTreeSet<(&'a str, &'a str)>>,
    reviewed_names: Vec<(String, String)>,
    names: BTreeMap<String, BTreeSet<String>>,
    links: Vec<(&'a str, bool, String)>,
}

fn unique<T: Ord>(values: &BTreeSet<T>) -> Option<&T> {
    if values.len() == 1 {
        values.first()
    } else {
        None
    }
}

impl<'a> Registry<'a> {
    fn declarations(&mut self, file: &'a str, tokens: &[&'a str]) {
        let mut class = None;
        let mut depth = 0usize;
        for (i, &token) in tokens.iter().enumerate() {
            match token {
                "class" if depth == 0 => {
                    class = tokens.get(i + 1).copied();
                    if let Some(name) = class {
                        self.classes.entry(name).or_default().insert(file);
                    }
                }
                "{" => depth += 1,
                "}" => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        class = None;
                    }
                }
                "static" if depth == 1 => {
                    let rest = &tokens[i + 1..];
                    let Some(rest) = rest
                        .strip_prefix(&["const"])
                        .or_else(|| rest.strip_prefix(&["final"]))
                    else {
                        continue;
                    };
                    let rest = rest.strip_prefix(&["String"]).unwrap_or(rest);
                    if let (Some(owner), [key, "=", value, ";", ..]) = (class, rest)
                        && let Some(value) = literal(value)
                    {
                        self.values.entry((owner, key)).or_default().insert(value);
                    }
                }
                _ => {}
            }
        }
    }

    fn visible_class(&self, name: &str) -> Option<&'a str> {
        let file = *unique(self.classes.get(name)?)?;
        self.visible.contains(file).then_some(file)
    }

    fn resolve(&self, tokens: &[&str]) -> Option<String> {
        match tokens {
            [s] => literal(s).map(str::to_owned),
            [class, ".", key] => {
                self.visible_class(class)?;
                unique(self.values.get(&(class, key))?).map(|s| s.to_string())
            }
            _ => None,
        }
    }

    fn destination(&self, builder: &[&str]) -> Option<&'a str> {
        builder
            .iter()
            .position(|t| *t == "=>" || *t == "return")
            .and_then(|i| {
                let tail = &builder[i + 1..];
                let tail = tail.strip_prefix(&["const"]).unwrap_or(tail);
                if let [class, "(", ..] = tail {
                    self.visible_class(class)
                } else {
                    None
                }
            })
    }

    fn register(&mut self, file: &'a str, path: String, name: Option<String>, builder: &[&str]) {
        let dest = self.destination(builder).unwrap_or(file);
        if let Some(name) = name {
            self.names.entry(name).or_default().insert(path.clone());
        }
        self.routes.entry(path).or_default().insert((file, dest));
    }

    fn visit(
        &mut self,
        project: &Project,
        file: &'a str,
        t: &[&'a str],
        factories: &mut Factories,
        native: bool,
    ) {
        let reviewed =
            !factories.empty() && project.roles.get(file) == Some(&super::classify::Role::Source);
        self.visible.clear();
        self.visible.insert(file.into());
        // A globally unique spelling is insufficient. Require an unqualified
        // import, including exports from a generated index file.
        let mut pending = vec![file.to_owned()];
        while let Some(source) = pending.pop() {
            let Some(text) = project.texts.get(&source) else {
                continue;
            };
            // Generated barrels can expose the same hundreds of files to
            // every screen. Resolve each re-export once in this snapshot.
            let targets = |prefix| {
                if !text.contains(prefix) {
                    return Vec::new();
                }
                super::native::lines(text, false)
                    .filter_map(|(_, code)| {
                        let spec = code.strip_prefix(prefix).and_then(quoted)?;
                        if [" if ", " hide ", " show ", " as "]
                            .iter()
                            .any(|key| code.contains(key))
                        {
                            return None;
                        }
                        super::native::dart_target(project, &source, spec)
                    })
                    .collect()
            };
            let imports;
            let adjacent = if source == file {
                imports = targets("import ");
                &imports
            } else {
                self.exports
                    .entry(source.clone())
                    .or_insert_with(|| targets("export "))
            };
            for target in adjacent {
                if self.visible.insert(target.clone()) {
                    pending.push(target.clone());
                }
            }
        }
        let mut ends = vec![0; t.len()];
        let mut opens = Vec::new();
        for (i, &token) in t.iter().enumerate() {
            match token {
                "(" | "{" | "[" => opens.push(i),
                ")" | "}" | "]" => {
                    if let Some(o) = opens.pop() {
                        ends[o] = i
                    }
                }
                _ => {}
            }
        }
        let mut parents: Vec<(usize, Option<String>)> = vec![];
        for i in 0..t.len() {
            let tail = &t[i..];
            while parents.last().is_some_and(|(end, _)| i >= *end) {
                parents.pop();
            }
            match tail {
                [key, "(", ..]
                    if reviewed
                        && ends[i + 1] > i + 1
                        && parents.len() < 32
                        && (i == 0 || t[i - 1] != ".")
                        && let Some(factory) =
                            factories.resolve(project, file, &self.visible, key) =>
                {
                    let end = ends[i + 1];
                    let body = &t[i + 2..end];
                    let path = field(body, &factory.path)
                        .and_then(|v| self.resolve(&v))
                        .filter(|s| {
                            !s.is_empty()
                                && s.len() <= 1024
                                && !s.starts_with("//")
                                && !s.contains(['?', '#'])
                        })
                        .and_then(|p| {
                            if p.starts_with('/') {
                                Some(p)
                            } else {
                                Some(format!(
                                    "{}/{}",
                                    parents.last()?.1.as_ref()?.trim_end_matches('/'),
                                    p
                                ))
                            }
                        });
                    if let Some(ref path) = path
                        && let Some(builder) = field(body, &factory.builder)
                        && let Some(dest) = self.destination(&builder)
                    {
                        self.reviewed
                            .entry(path.clone())
                            .or_default()
                            .insert((file, dest));
                        if let Some(name) = factory
                            .name
                            .as_ref()
                            .and_then(|key| field(body, key))
                            .and_then(|value| self.resolve(&value))
                        {
                            self.reviewed_names.push((name, path.clone()));
                        }
                        *factories.used.entry(factory.hint.clone()).or_default() += 1;
                    }
                    parents.push((end, path));
                }
                _ if !native => continue,
                ["FFRoute" | "GoRoute", "(", ..] if ends[i + 1] > i + 1 && parents.len() < 32 => {
                    let end = ends[i + 1];
                    let body = &t[i + 2..end];
                    let path = field(body, "path")
                        .and_then(|v| self.resolve(&v))
                        .and_then(|p| {
                            if p.starts_with('/') {
                                return Some(p);
                            }
                            let base = parents.last()?.1.as_ref()?;
                            Some(format!("{}/{}", base.trim_end_matches('/'), p))
                        });
                    if let Some(ref path) = path {
                        let name = field(body, "name").and_then(|v| self.resolve(&v));
                        let builder = field(body, "builder").unwrap_or_default();
                        self.register(file, path.clone(), name, &builder);
                    }
                    parents.push((end, path));
                }
                ["routes", ":", "{", ..] if ends[i + 2] > i + 2 => {
                    let end = ends[i + 2];
                    let mut j = i + 3;
                    while j + 1 < end {
                        let mut k = j;
                        while k < end && t[k] != "," {
                            k = ends[k].max(k) + 1;
                        }
                        if let Some(path) = literal(t[j]).filter(|p| p.starts_with('/'))
                            && t[j + 1] == ":"
                            && k >= j + 2
                        {
                            self.register(file, path.into(), None, &t[j + 2..k]);
                        }
                        j = k + 1;
                    }
                }
                _ => {
                    let (first, named) = match tail {
                        [
                            "context",
                            ".",
                            method @ ("go" | "push" | "goNamed" | "pushNamed"),
                            "(",
                            ..,
                        ] => (4, method.ends_with("Named")),
                        ["Navigator", ".", "pushNamed", "(", "context", ",", ..] => (6, false),
                        [
                            "Navigator",
                            ".",
                            "of",
                            "(",
                            "context",
                            ")",
                            ".",
                            "pushNamed",
                            "(",
                            ..,
                        ] => (9, false),
                        _ => continue,
                    };
                    let arg = &tail[first..];
                    if let Some(stop) = arg.iter().take(4).position(|s| matches!(*s, "," | ")"))
                        && let Some(target) = self.resolve(&arg[..stop])
                    {
                        self.links.push((file, named, target));
                    }
                }
            }
        }
    }

    fn finish(mut self, package: &str, model: &mut Model) {
        self.reviewed
            .retain(|path, _| !self.routes.contains_key(path));
        for (name, path) in self.reviewed_names {
            if self.reviewed.get(&path).and_then(unique).is_some() {
                self.names.entry(name).or_default().insert(path);
            }
        }
        let reviewed: BTreeSet<_> = self.reviewed.keys().cloned().collect();
        self.routes.append(&mut self.reviewed);
        let mut origins = BTreeMap::<_, Vec<_>>::new();
        for (path, values) in &self.routes {
            if let Some(&(declaration, file)) = unique(values) {
                origins.entry(file).or_default().push(path);
                model.pages.push(Page {
                    path: path.clone(),
                    registration: reviewed.contains(path),
                    package: package.into(),
                    file: file.into(),
                    declaration: (file != declaration).then(|| declaration.into()),
                });
                model.sources.insert("flutter".into());
            }
        }
        for (file, named, value) in self.links {
            let target = if named {
                self.names.get(&value).and_then(unique)
            } else {
                Some(&value)
            };
            if let Some(to) = target
                && self.routes.get(to).and_then(unique).is_some()
                && let Some(paths) = origins.get(file)
                && paths.len() == 1
            {
                model.navigation.push(Navigation {
                    from: paths[0].clone(),
                    to: to.clone(),
                    via: file.into(),
                    package: package.into(),
                });
            }
        }
    }
}

pub(super) fn candidates(project: &Project) -> BTreeMap<Hint, usize> {
    let mut factories = Factories::discover(project, true);
    if !factories.empty() {
        collect(project, &mut factories);
    }
    factories.used
}

fn collect<'a>(project: &'a Project, factories: &mut Factories) -> BTreeMap<&'a str, Registry<'a>> {
    let mut packages = BTreeMap::<_, Registry>::new();
    for pass in 0..2 {
        for (file, text) in &project.texts {
            if !file.ends_with(".dart") {
                continue;
            }
            let custom = pass == 1
                && project.roles.get(file) == Some(&super::classify::Role::Source)
                && factories.possible(text);
            let registry = custom
                || text.contains("GoRoute")
                || text.contains("FFRoute")
                || text.contains("routes");
            if (pass == 0 && !text.contains("class "))
                || (pass == 1
                    && !registry
                    && !text.contains("context.go")
                    && !text.contains("context.push")
                    && !text.contains("pushNamed"))
            {
                continue;
            }
            let pkg = project.package_of(file).map_or("", |p| p.dir.as_str());
            let app = packages.entry(pkg).or_default();
            let tokens = wrappers::tokens(text);
            if pass == 0 {
                app.declarations(file, &tokens);
                continue;
            }
            let native = tokens.windows(2).any(|w| {
                w[0] == "import"
                    && literal(w[1]).is_some_and(|p| {
                        p.starts_with("package:flutter/") || p.starts_with("package:go_router/")
                    })
            });
            if custom || native {
                app.visit(project, file, &tokens, factories, native);
            }
        }
    }
    packages
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    let mut factories = Factories::discover(project, false);
    for (package, app) in collect(project, &mut factories) {
        app.finish(package, model);
    }
    if !factories.used.is_empty() {
        model.sources.insert("registrations".into());
    }
    let stale = project
        .config
        .registrations
        .iter()
        .filter(|h| h.kind == Kind::Page && !factories.used.contains_key(h))
        .count();
    if stale > 0 {
        model.diagnostics.push(format!(
            "Page helpers without a current matching use: {stale}."
        ));
    }
}
