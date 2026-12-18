//! Dependency names from package manifests, for every ecosystem the catalog
//! knows. Versions, URLs, scripts and other values are never kept.
use super::catalog::Ecosystem;

pub(super) const NAMES: &[&str] = &[
    "package.json",
    "Cargo.toml",
    "pubspec.yaml",
    "pyproject.toml",
    "requirements.txt",
    "go.mod",
    "pom.xml",
    "build.gradle",
    "build.gradle.kts",
];

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Dependency {
    pub name: String,
    pub line: usize,
    /// Declared for development or tests only.
    pub dev: bool,
}

pub(super) fn ecosystem(base: &str) -> Option<Ecosystem> {
    Some(match base {
        "package.json" => Ecosystem::Npm,
        "requirements.txt" | "pyproject.toml" => Ecosystem::PyPI,
        "Cargo.toml" => Ecosystem::Cargo,
        "go.mod" => Ecosystem::Go,
        "pom.xml" | "build.gradle" | "build.gradle.kts" => Ecosystem::Maven,
        "pubspec.yaml" => Ecosystem::Pub,
        _ => return None,
    })
}

fn name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
}

fn quoted(raw: &str) -> Option<&str> {
    let raw = raw.trim();
    let quote = raw.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    raw[1..].split(quote).next()
}

fn requirement(raw: &str) -> Option<&str> {
    let value = quoted(raw).unwrap_or(raw.trim());
    value.split(['=', '<', '>', '~', '!', '[', ';', ' ', '@']).next().map(str::trim).filter(|v| name(v))
}

/// Every dependency a manifest declares, in file order.
pub(super) fn dependencies(base: &str, body: &str) -> Vec<Dependency> {
    let mut found = Vec::new();
    fn add(found: &mut Vec<Dependency>, value: &str, line: usize, dev: bool) {
        if name(value) && !found.iter().any(|d| d.name == value) {
            found.push(Dependency { name: value.to_owned(), line, dev });
        }
    }
    if base == "package.json" {
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(body) else { return found };
        for group in ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"] {
            for key in doc[group].as_object().into_iter().flat_map(|deps| deps.keys()) {
                let quoted = format!("\"{key}\"");
                let line = body.lines().position(|l| l.contains(&quoted)).map_or(1, |i| i + 1);
                let scoped = key.strip_prefix('@').and_then(|k| k.split_once('/')).is_some_and(|(s, n)| name(s) && name(n));
                if (name(key) || scoped) && !found.iter().any(|d| d.name == *key) {
                    found.push(Dependency { name: key.clone(), line, dev: group == "devDependencies" });
                }
            }
        }
        return found;
    }
    let mut section = false;
    let mut dev = false;
    let mut block = false;
    for (index, raw) in body.lines().take(4000).enumerate() {
        let line = raw.trim();
        let n = index + 1;
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        match base {
            "requirements.txt" => {
                if !line.starts_with('-') && let Some(r) = requirement(line) {
                    add(&mut found, r, n, false)
                }
            }
            "go.mod" => {
                if line == ")" {
                    block = false;
                    continue;
                }
                let rest = if block { Some(line) } else { line.strip_prefix("require ") };
                if line == "require (" {
                    block = true;
                    continue;
                }
                if let Some(module) = rest.and_then(|r| r.split_whitespace().next()).filter(|m| *m != "(") {
                    add(&mut found, module, n, false);
                }
            }
            "pom.xml" => {
                if line.starts_with("<scope>test</scope>") && let Some(last) = found.last_mut() {
                    last.dev = true
                }
                if let Some(artifact) = line.strip_prefix("<artifactId>").and_then(|v| v.split_once("</artifactId>")).map(|(v, _)| v) {
                    add(&mut found, artifact, n, false);
                }
            }
            "build.gradle" | "build.gradle.kts" => {
                let Some((kind, args)) = line.split_once(['(', ' ']) else { continue };
                if !kind.ends_with("mplementation") && !matches!(kind, "api" | "compileOnly" | "runtimeOnly" | "kapt" | "annotationProcessor") {
                    continue;
                }
                let args = args.trim_start_matches(['(', ' ']);
                if let Some(coordinate) = quoted(args)
                    && let Some(artifact) = coordinate.split(':').nth(1)
                {
                    add(&mut found, artifact, n, kind.starts_with("test"));
                }
            }
            "pubspec.yaml" => {
                if !raw.starts_with(char::is_whitespace) {
                    section = matches!(line, "dependencies:" | "dev_dependencies:");
                    dev = line == "dev_dependencies:";
                    continue;
                }
                if section && raw.starts_with("  ") && !raw.starts_with("   ") && let Some((key, _)) = line.split_once(':') {
                    add(&mut found, key.trim(), n, dev)
                }
            }
            "Cargo.toml" | "pyproject.toml" => {
                if line.starts_with('[') {
                    let header = line.trim_matches(['[', ']']);
                    let table = header.rsplit_once('.').map_or(header, |(head, _)| head);
                    let tables = |h: &str| {
                        matches!(h, "dependencies" | "dev-dependencies" | "build-dependencies" | "workspace.dependencies"
                            | "tool.poetry.dependencies" | "tool.poetry.dev-dependencies")
                            || h.ends_with(".dependencies") && h.starts_with("target.")
                            || h.starts_with("tool.poetry.group.") && h.ends_with(".dependencies")
                    };
                    section = tables(header);
                    dev = header.contains("dev-") || header.contains(".group.");
                    // `[dependencies.axum]` names one dependency.
                    if !section && tables(table) {
                        let key = header.rsplit('.').next().unwrap_or("").trim_matches('"');
                        add(&mut found, key, n, table.contains("dev-"));
                    }
                    block = false;
                    continue;
                }
                if base == "pyproject.toml" && line.starts_with("dependencies") && line.contains('[') {
                    block = !line.ends_with(']');
                    for spec in line.split_once('[').unwrap().1.split(',') {
                        if let Some(r) = quoted(spec).and_then(requirement) { add(&mut found, r, n, false) }
                    }
                    continue;
                }
                if block {
                    if line.starts_with(']') {
                        block = false;
                        continue;
                    }
                    if let Some(r) = quoted(line).and_then(requirement) { add(&mut found, r, n, false) }
                    continue;
                }
                if section
                    && let Some((key, _)) = line.split_once('=')
                {
                    let key = key.trim().trim_matches('"');
                    if key != "python" { add(&mut found, key, n, dev) }
                }
            }
            _ => {}
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(base: &str, body: &str) -> Vec<(String, bool)> {
        dependencies(base, body).into_iter().map(|d| (d.name, d.dev)).collect()
    }

    #[test]
    fn reads_every_ecosystem() {
        assert_eq!(
            names("package.json", r#"{"dependencies":{"@nestjs/core":"1"},"devDependencies":{"next":"1"},"scripts":{"next":"x"}}"#),
            [("@nestjs/core".into(), false), ("next".into(), true)]
        );
        assert_eq!(
            names("go.mod", "module x\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.9.1\nrequire (\n\tgithub.com/labstack/echo/v4 v4.11.0 // indirect\n)\n"),
            [("github.com/gin-gonic/gin".into(), false), ("github.com/labstack/echo/v4".into(), false)]
        );
        assert_eq!(
            names("Cargo.toml", "[package]\nname = \"x\"\n[dependencies]\naxum = \"0.7\"\n[dependencies.tokio]\nversion = \"1\"\n[dev-dependencies]\ninsta = \"1\"\n"),
            [("axum".into(), false), ("tokio".into(), false), ("insta".into(), true)]
        );
        assert_eq!(
            names("pom.xml", "<dependency>\n<groupId>org.springframework.boot</groupId>\n<artifactId>spring-boot-starter-web</artifactId>\n</dependency>"),
            [("spring-boot-starter-web".into(), false)]
        );
        assert_eq!(
            names("build.gradle.kts", "dependencies {\n  implementation(\"org.springframework.boot:spring-boot-starter-web\")\n  testImplementation 'org.junit:junit-bom:5'\n}"),
            [("spring-boot-starter-web".into(), false), ("junit-bom".into(), true)]
        );
        assert_eq!(
            names("pyproject.toml", "[project]\nname = \"x\"\ndependencies = [\n  \"FastAPI>=0.1\",\n  \"sqlalchemy[asyncio]\",\n]\n"),
            [("FastAPI".into(), false), ("sqlalchemy".into(), false)]
        );
        assert_eq!(names("requirements.txt", "# x\nflask==3\n-r base.txt\npsycopg2-binary\n"), [("flask".into(), false), ("psycopg2-binary".into(), false)]);
        assert_eq!(
            names("pubspec.yaml", "name: x\ndependencies:\n  flutter:\n    sdk: flutter\n  http: ^1\ndev_dependencies:\n  lints: ^1\n"),
            [("flutter".into(), false), ("http".into(), false), ("lints".into(), true)]
        );
    }
}
