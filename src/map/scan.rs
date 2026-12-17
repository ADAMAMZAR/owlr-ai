//! File discovery shared by the extractors: project files, packages, module
//! keys and JS/TS imports.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::Path,
};

/// Files that make their folder a package.
const MANIFESTS: &[&str] = &["package.json", "Cargo.toml", "pubspec.yaml", "pyproject.toml", "go.mod", "pom.xml"];
const CODE_EXTENSIONS: &[&str] = &["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
pub(super) const MAX_TEXT: u64 = 1 << 20;

pub struct Project {
    pub config: super::config::Config,
    pub dart_packages: super::native::Packages,
    pub roles: BTreeMap<String, super::classify::Role>,
    /// Every file, relative to the root, with `/` separators, sorted.
    pub files: BTreeSet<String>,
    /// Bounded code and schema inputs. Generated Dart clients can exceed 1 MiB.
    pub texts: BTreeMap<String, String>,
    /// Technology proposals of each manifest: catalog id and evidence.
    pub manifests: BTreeMap<String, Vec<(&'static str, &'static str)>>,
    pub(super) infrastructure: super::infrastructure::Inventory,
    /// Databases named by package manifests and compose files.
    pub stores: BTreeMap<String, Vec<(usize, &'static str, &'static str)>>,
    pub(super) python: BTreeMap<String, super::python::Unit>,
    pub(super) requests: BTreeMap<String, Vec<(super::http::Wrapper, super::model::ClientCall)>>,
    pub packages: BTreeMap<String, Package>,
    /// Folders without a manifest that build and deploy their own image.
    applications: BTreeSet<String>,
}

pub struct Package {
    /// Folder relative to the root, empty for the root itself.
    pub dir: String,
    pub next: bool,
}

impl Package {
    pub fn relative<'a>(&self, file: &'a str) -> Option<&'a str> {
        if self.dir.is_empty() { Some(file) } else { file.strip_prefix(&self.dir)?.strip_prefix('/') }
    }
}

impl Project {
    pub fn load(root: &Path) -> io::Result<Self> {
        Self::load_filtered(root, |_| true)
    }

    pub(super) fn load_filtered(root: &Path, allow: impl Fn(&str) -> bool) -> io::Result<Self> {
        let mut inventory = super::inventory::Inventory::discover(root)?;
        let mut roles = super::classify::classify(&inventory.files);
        let config = super::config::Config::load(root, &mut inventory, &mut roles);
        inventory.files.retain(|file| {
            if allow(file) { return true; }
            roles.remove(file);
            false
        });
        let mut files = inventory.files;
        files.retain(|file| !roles[file].support());
        let mut texts = BTreeMap::new();
        let mut packages = BTreeMap::new();
        let mut manifests = BTreeMap::new();
        let mut infrastructure = super::infrastructure::Inventory::default();
        let mut stores = BTreeMap::new();
        let mut dart_packages = BTreeMap::new();
        for file in &files {
            let (dir, name) = file.rsplit_once('/').unwrap_or(("", file));
            if MANIFESTS.contains(&name) {
                let package = packages.entry(dir.to_owned()).or_insert_with(|| Package {
                    dir: dir.to_owned(), next: false,
                });
                if let Some(text) = read_text(root, file)? {
                    if name == "package.json" {
                        package.next = super::manifests::dependencies(name, &text).iter().any(|d| d.name == "next");
                    } else if name == "pubspec.yaml" {
                        super::native::register_package(&mut dart_packages, dir, &text);
                    }
                    let signals = super::technology::manifest(name, &text);
                    if !signals.is_empty() { manifests.insert(file.clone(), signals); }
                    let found = super::stores::manifest(name, &text);
                    if !found.is_empty() { stores.insert(file.clone(), found); }
                    if name == "pyproject.toml" { texts.insert(file.clone(), text); }
                }
                continue;
            }
            if has_extension(file, &["yml", "yaml"]) {
                if let Ok(Some(text)) = read_text(root, file) {
                    if roles[file] != super::classify::Role::Test {
                        infrastructure.yaml(file, &text);
                    }
                    let signals = super::technology::manifest(name, &text);
                    if !signals.is_empty() { manifests.insert(file.clone(), signals); }
                    let found = super::stores::manifest(name, &text);
                    if !found.is_empty() { stores.insert(file.clone(), found); }
                }
                continue;
            }
            if super::infrastructure::dockerfile(name) && roles[file] != super::classify::Role::Test {
                if let Ok(Some(text)) = read_text(root, file) {
                    infrastructure.docker(file, &text);
                }
                continue;
            }
            let schema = file.ends_with(".prisma") || (file.ends_with(".sql") && super::sql::is_schema_file(file));
            if (schema || is_code(file) || name == "requirements.txt" || super::api::proxy(file)
                || has_extension(file, &["dart", "py", "cql", "rs", "go", "java", "kt"]))
                && let Some(text) = read_text(root, file)? {
                if name == "requirements.txt" {
                    let signals = super::technology::manifest(name, &text);
                    if !signals.is_empty() { manifests.insert(file.clone(), signals); }
                }
                texts.insert(file.clone(), text);
            } else if matches!(name, "build.gradle" | "build.gradle.kts")
                // Gradle files of mobile platforms do not make a package.
                && let Some(text) = read_text(root, file)? {
                let signals = super::technology::manifest(name, &text);
                if !signals.is_empty() { manifests.insert(file.clone(), signals); }
            }
        }
        infrastructure.pipeline(root);
        let mut parser = super::python::parser();
        let python = texts.iter().filter(|(file, _)| file.ends_with(".py"))
            .filter_map(|(file, text)| super::python::parse(file, text, &mut parser).map(|unit| (file.clone(), unit)))
            .collect();
        let requests = texts.iter().filter_map(|(file, text)| {
            super::http::parse(file, text).map(|calls| (file.clone(), calls))
        }).collect();
        let mut project = Self { files, texts, packages, roles, config, dart_packages, manifests, stores, python, requests, infrastructure,
            applications: BTreeSet::new() };
        project.applications = super::infrastructure::applications(&project);
        super::registrations::refresh(&mut project, &mut parser, None);
        Ok(project)
    }

    pub fn package_of(&self, file: &str) -> Option<&Package> {
        let mut path = file;
        while let Some((dir, _)) = path.rsplit_once('/') {
            if let Some(package) = self.packages.get(dir) {
                return Some(package);
            }
            path = dir;
        }
        self.packages.get("")
    }

    pub fn owner<'a>(&'a self, file: &str) -> &'a str {
        let package = self.package_of(file).map_or("", |p| p.dir.as_str());
        let owner = super::classify::ancestors(file)
            .find_map(|dir| self.config.components.get(dir))
            .filter(|c| c.path.len() >= package.len())
            .map_or(package, |c| c.path.as_str());
        if owner.is_empty() { self.application(file).unwrap_or(owner) } else { owner }
    }

    pub fn application(&self, file: &str) -> Option<&str> {
        if self.applications.is_empty() { return None; }
        super::classify::ancestors(file).find_map(|dir| self.applications.get(dir)).map(String::as_str)
    }

    /// Keep the full relative directory in the identity. Two packages can have
    /// the same basename, and `src/cart` and `cart` can coexist in one package.
    pub fn module_of(&self, file: &str) -> String {
        let package = self.owner(file);
        let rest = if package.is_empty() { file } else { &file[package.len() + 1..] };
        let source = rest.strip_prefix("src/").unwrap_or(rest);
        let leaf = source.split_once('/').map_or(source, |(_, tail)| tail);
        let dir = file[..file.len() - leaf.len()].trim_end_matches('/');
        // Reserve the legacy dependency markers used by v1 readers.
        match dir {
            "" => "(root)".to_owned(),
            "database" | "(root)" => format!("./{dir}"),
            _ if dir.ends_with(" (HTTP)") => format!("{dir}/"),
            _ => dir.to_owned(),
        }
    }

    /// The inventory contains all files. Schema files, manifests and passive
    /// assets do not create application modules just by being present.
    pub fn module_files(&self) -> impl Iterator<Item = &String> {
        self.files.iter().filter(|file| {
            let name = file.rsplit('/').next().unwrap_or(file);
            !MANIFESTS.contains(&name) && !has_extension(file, &[
                "sql", "prisma", "cql", "json", "lock", "md", "txt", "png", "jpg", "gif", "ico",
                "svg", "woff", "woff2", "pdf", "zip", "exe", "dll", "so", "dylib", "pyc",
            ])
        })
    }

    pub fn code_files(&self) -> impl Iterator<Item = (&String, &String)> {
        self.texts.iter().filter(|(file, _)| is_code(file))
    }

    /// Resolves a relative import to a project file.
    pub fn resolve(&self, from: &str, specifier: &str) -> Option<String> {
        if !specifier.starts_with('.') {
            return None;
        }
        let mut parts: Vec<&str> = from.split('/').collect();
        parts.pop();
        for segment in specifier.split('/') {
            match segment {
                "" | "." => {}
                ".." => {
                    parts.pop()?;
                }
                segment => parts.push(segment),
            }
        }
        let base = parts.join("/");
        ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", "/index.ts", "/index.tsx", "/index.js"]
            .iter()
            .map(|suffix| format!("{base}{suffix}"))
            .find(|candidate| self.files.contains(candidate))
            // With ES modules, TypeScript imports `./keys.js` for `keys.ts`.
            .or_else(|| {
                let (stem, extension) = base.rsplit_once('.').filter(|(_, e)| matches!(*e, "js" | "jsx" | "mjs" | "cjs"))?;
                let source = extension.replace("js", "ts");
                [format!("{stem}.{source}"), format!("{stem}.tsx")].into_iter().find(|candidate| self.files.contains(candidate))
            })
    }
}

pub(super) fn read_text(root: &Path, file: &str) -> io::Result<Option<String>> {
    let path = root.join(file);
    let meta = fs::symlink_metadata(&path)?;
    let limit = if file.ends_with(".dart") { 4 * MAX_TEXT } else { MAX_TEXT };
    if !meta.is_file() || meta.len() > limit { return Ok(None); }
    if meta.len() == 0 { return Ok(Some(String::new())); }
    Ok(super::config::bounded(&path, limit).ok().and_then(|bytes| String::from_utf8(bytes).ok()))
}

pub fn has_extension(file: &str, extensions: &[&str]) -> bool {
    file.rsplit_once('.').is_some_and(|(_, extension)| extensions.contains(&extension))
}

pub fn is_code(file: &str) -> bool {
    has_extension(file, CODE_EXTENSIONS)
}

/// Module specifiers of `import … from '…'`, `import '…'`, `export … from '…'`,
/// `import('…')` and `require('…')`.
pub fn import_specifiers(text: &str) -> Vec<&str> {
    let mut specifiers = Vec::new();
    for (index, quote) in text.char_indices() {
        if quote != '\'' && quote != '"' {
            continue;
        }
        let before = text[..index].trim_end();
        let is_import = ends_with_word(before, "from")
            || ends_with_word(before, "import")
            || before.ends_with("import(")
            || before.ends_with("require(");
        if !is_import {
            continue;
        }
        if let Some(end) = text[index + 1..].find(quote) {
            let specifier = &text[index + 1..index + 1 + end];
            if !specifier.contains('\n') {
                specifiers.push(specifier);
            }
        }
    }
    specifiers
}

/// The package an external specifier names: `@scope/name` or `name`.
pub fn package_name(specifier: &str) -> Option<String> {
    if specifier.starts_with('.') || specifier.starts_with('/') || specifier.contains(':') {
        return None;
    }
    let mut parts = specifier.split('/');
    let first = parts.next()?;
    Some(if first.starts_with('@') {
        format!("{first}/{}", parts.next()?)
    } else {
        first.to_string()
    })
}

pub fn ends_with_word(text: &str, word: &str) -> bool {
    text.strip_suffix(word)
        .is_some_and(|rest| rest.chars().last().is_none_or(|c| !is_identifier(c) && c != '.'))
}

pub fn is_identifier(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '$'
}

/// Reads a string literal starting at `text[start]` (`'`, `"` or a backtick)
/// and returns its contents and the offset after the closing quote.
pub fn string_at(text: &str, start: usize) -> Option<(&str, usize)> {
    let quote = text[start..].chars().next()?;
    if !matches!(quote, '\'' | '"' | '`') {
        return None;
    }
    let end = text[start + 1..].find(quote)? + start + 1;
    Some((&text[start + 1..end], end + 1))
}

/// Splits a URL path into segments, treating `:id`, `[id]`, `[...all]` and
/// `*` as parameters.
pub fn path_matches(pattern: &str, path: &str) -> bool {
    let mut segments = pattern.split('/').filter(|s| !s.is_empty());
    let mut actual = path.split('/').filter(|s| !s.is_empty());
    let catch_all = segments.clone().next_back().is_some_and(|s| s.starts_with("[...") || s.starts_with("[[..."));
    if catch_all {
        segments.next_back();
    }
    for expected in segments {
        let Some(value) = actual.next() else { return false };
        if expected != value && expected != "*" && !expected.starts_with([':', '[']) && !(catch_all && value == "*") {
            return false;
        }
    }
    catch_all || actual.next().is_none()
}

/// Normalizes a link or request target written in code: keeps the path,
/// drops the query and fragment and writes interpolations as `*`.
pub fn normalize_target(raw: &str) -> Option<String> {
    let mut raw = raw.trim();
    // A leading interpolation is a base URL such as `${API}`.
    if raw.starts_with("${")
        && let Some(end) = raw.find('}')
    {
        raw = &raw[end + 1..];
    }
    for scheme in ["http://", "https://"] {
        if let Some(rest) = raw.strip_prefix(scheme) {
            raw = rest.find('/').map_or("/", |slash| &rest[slash..]);
        }
    }
    if !raw.starts_with('/') {
        return None;
    }
    let raw = raw.split(['?', '#']).next().unwrap_or(raw);
    let mut path = String::new();
    let mut rest = raw;
    while let Some(start) = rest.find("${") {
        path.push_str(&rest[..start]);
        path.push('*');
        rest = rest[start..].find('}').map_or("", |end| &rest[start + end + 1..]);
    }
    path.push_str(rest);
    path.truncate(path.trim_end_matches('/').len().max(1));
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_import_specifiers() {
        let text = "import { a,\n  b } from './x';\nimport './side';\nexport * from \"../y\";\nconst z = require('zz');\nconst from = 'not';";
        assert_eq!(import_specifiers(text), ["./x", "./side", "../y", "zz"]);
    }

    #[test]
    fn names_packages() {
        assert_eq!(package_name("@prisma/client").as_deref(), Some("@prisma/client"));
        assert_eq!(package_name("next/link").as_deref(), Some("next"));
        assert_eq!(package_name("./local"), None);
        assert_eq!(package_name("node:fs"), None);
    }

    #[test]
    fn normalizes_targets() {
        assert_eq!(normalize_target("${API}/products/${id}?x=1").as_deref(), Some("/products/*"));
        assert_eq!(normalize_target("http://localhost:3001/me").as_deref(), Some("/me"));
        assert_eq!(normalize_target("/cart/").as_deref(), Some("/cart"));
        assert_eq!(normalize_target("/").as_deref(), Some("/"));
        assert_eq!(normalize_target("mailto:x"), None);
    }

    #[test]
    fn matches_parameters() {
        assert!(path_matches("/products/:id", "/products/*"));
        assert!(path_matches("/products/[id]", "/products/*"));
        assert!(path_matches("/products/[id]", "/products/42"));
        assert!(!path_matches("/products", "/products/*"));
        assert!(!path_matches("/cart/items", "/cart/*"));
        assert!(path_matches("/docs/[...slug]", "/docs/a/b"));
        assert!(path_matches("//docs/[[...slug]]/", "/docs"));
        assert!(path_matches("/docs/[...slug]", "/*/intro"));
        assert!(!path_matches("/docs/[...slug]", "/"));
        assert!(!path_matches("/docs/[...slug]/end", "/docs/x/y/end"));
        assert!(path_matches("/", "///"));
    }
}
