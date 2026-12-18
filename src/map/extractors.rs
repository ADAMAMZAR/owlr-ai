//! Route declaration styles. Rust counts the declarations each style would
//! read in a directory and proposes them; the assisted scan confirms the
//! styles of each component. A normal scan reads only confirmed styles, so a
//! new file under a confirmed convention appears without another review.
use super::{
    model::Route,
    native::lines,
    scan::{Project, has_extension, import_specifiers, is_code},
};
use regex_lite::Regex;
use std::{
    collections::BTreeMap,
    sync::LazyLock,
};

/// Styles that owlr read before reviews existed. A directory without a
/// verdict, such as a manual component or one added after the last review,
/// keeps them, and nothing else, until a review decides.
pub(super) const LEGACY: &[&str] = &["nest", "next", "fastapi", "flutter"];

/// Whether `style` applies to `file`. The verdict on its directory decides.
pub(super) fn active(project: &Project, file: &str, style: &str) -> bool {
    let directory = super::technology::directory(project, file);
    match project.config.route_styles.get(directory) {
        Some(styles) => styles.contains(style),
        // Standalone root scripts supported by the original file scanner.
        None if directory.is_empty() && matches!(style, "express" | "hono") => true,
        None => LEGACY.contains(&style),
    }
}

const SPRING: &[(&str, &str)] = &[
    ("@GetMapping", "GET"),
    ("@PostMapping", "POST"),
    ("@PutMapping", "PUT"),
    ("@PatchMapping", "PATCH"),
    ("@DeleteMapping", "DELETE"),
    ("@RequestMapping", "ALL"),
];

static JS_ROUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b[A-Za-z_$][\w$]*\.(?:get|post|put|patch|delete|all|options|head)\(\s*['"`]/"#).unwrap()
});
static GO_HTTP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(\w+)\.(?:HandleFunc|Handle)\(\s*"([^"]+)"\s*(?:,\s*([\w.]+))?"#).unwrap()
});
static GO_UPPER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(\w+)\.(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any)\(\s*"([^"]*)"\s*(?:,\s*(.*))?"#).unwrap()
});
static GO_GROUP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(\w+)\s*:?=\s*(\w+)\.Group\(\s*"([^"]*)""#).unwrap()
});
static CHI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b(\w+)\.(Get|Post|Put|Patch|Delete|Head|Options|HandleFunc|Handle)\(\s*"([^"]*)"\s*(?:,\s*(.*))?"#).unwrap()
});
static CHI_ROUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\b\w+\.Route\(\s*"([^"]*)"\s*,\s*func\("#).unwrap()
});
static AXUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\.route\(\s*"([^"]+)"\s*,(.*)"#).unwrap());
static AXUM_METHOD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:^|[^\w])(get|post|put|patch|delete|head|options|any)\(\s*([\w:]+)"#).unwrap()
});
static ACTIX_ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"^#\[(?:actix_web::)?(get|post|put|patch|delete|head|options)\(\s*"([^"]+)""#).unwrap()
});
static ACTIX_ROUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:resource|route)\(\s*"([^"]+)"\s*\)?\s*[,.]\s*(?:route\()?\s*web::(get|post|put|patch|delete|head)\(\)\.to\(([\w:]+)"#).unwrap()
});
static FN_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bfn\s+(\w+)").unwrap());

fn imports(text: &str, packages: &[&str]) -> bool {
    import_specifiers(text).iter().any(|s| packages.iter().any(|p| s == p || s.starts_with(&format!("{p}/"))))
}

fn go_imports(text: &str, module: &str) -> bool {
    text.contains(&format!("\"{module}")) && text.contains("import")
}

/// Declarations each style would read in one file.
pub(super) fn detect(project: &Project, file: &str, text: &str) -> Vec<(&'static str, usize)> {
    let mut found = vec![];
    if is_code(file) {
        if text.contains("@Controller(") && imports(text, &["@nestjs/common"]) {
            let n = super::routes::nest_methods(text);
            found.push(("nest", n.max(1)));
        }
        if super::routes::is_next_handler(project, file) {
            found.push(("next", 1));
        }
        let calls = JS_ROUTE.find_iter(text).count();
        for (style, packages) in [
            ("express", &["express"][..]),
            ("koa", &["koa-router", "@koa/router", "koa"][..]),
            ("hono", &["hono"][..]),
            ("fastify", &["fastify"][..]),
        ] {
            let routes = if style == "fastify" { calls + text.matches(".route({").count() } else { calls };
            if routes > 0 && imports(text, packages) {
                found.push((style, routes));
            }
        }
    } else if has_extension(file, &["java", "kt"]) {
        let n = SPRING.iter().map(|(a, _)| text.matches(a).count()).sum::<usize>();
        if n > 0 && (text.contains("@RestController") || text.contains("@Controller")) {
            found.push(("spring", n));
        }
    } else if file.ends_with(".go") {
        let http = GO_HTTP.find_iter(text).count();
        if http > 0 && go_imports(text, "net/http") {
            found.push(("go-http", http));
        }
        let upper = GO_UPPER.find_iter(text).count();
        if upper > 0 && go_imports(text, "github.com/gin-gonic/gin") {
            found.push(("gin", upper));
        }
        if upper > 0 && go_imports(text, "github.com/labstack/echo") {
            found.push(("echo", upper));
        }
        let chi = CHI.find_iter(text).count();
        if chi > 0 && go_imports(text, "github.com/go-chi/chi") {
            found.push(("chi", chi));
        }
    } else if file.ends_with(".rs") {
        let axum = AXUM.find_iter(text).count();
        if axum > 0 && text.contains("axum") {
            found.push(("axum", axum));
        }
        let actix = text.lines().filter(|l| ACTIX_ATTRIBUTE.is_match(l.trim())).count() + ACTIX_ROUTE.find_iter(text).count();
        if actix > 0 && text.contains("actix_web") {
            found.push(("actix", actix));
        }
    } else if file.ends_with(".py") {
        let n = project.python.get(file).map_or(0, |u| {
            // An application without routes yet still proposes the style.
            let declared = u.endpoints.len() + u.mounts.len() + u.review.unresolved;
            declared.max(usize::from(!u.apps.is_empty() || !u.routers.is_empty()))
        });
        if n > 0 {
            found.push(("fastapi", n));
        }
    } else if file.ends_with(".dart") && (text.contains("GoRoute(") || text.contains("routes:") || text.contains("Navigator.")) {
        found.push(("flutter", 1));
    }
    found
}

/// Directory → style → declarations Rust would read, for setup and refresh.
pub(super) fn styles(project: &Project) -> BTreeMap<String, BTreeMap<&'static str, usize>> {
    let mut result = BTreeMap::<String, BTreeMap<&'static str, usize>>::new();
    for (file, text) in &project.texts {
        if project.roles.get(file) != Some(&super::classify::Role::Source) {
            continue;
        }
        for (style, n) in detect(project, file, text) {
            let dir = super::technology::directory(project, file).to_owned();
            *result.entry(dir).or_default().entry(style).or_default() += n;
        }
    }
    result
}

fn route(file: &str, line: usize, method: &str, path: &str, handler: String, source: &str) -> Route {
    Route {
        line: Some(line),
        protocol: None,
        file: file.into(),
        handler,
        method: method.into(),
        path: if path.is_empty() { "/".into() } else { path.into() },
        source: source.into(),
        access: Default::default(),
        mount_hint: false,
    }
}

fn join(prefix: &str, path: &str) -> String {
    let segments: Vec<&str> = prefix.split('/').chain(path.split('/')).filter(|s| !s.is_empty()).collect();
    format!("/{}", segments.join("/"))
}

/// `{id}` and `<id>` path parameters, written the way the map compares them.
fn parameters(path: &str) -> String {
    path.split('/')
        .map(|s| {
            s.strip_prefix('{')
                .and_then(|p| p.strip_suffix('}'))
                .or_else(|| s.strip_prefix('<').and_then(|p| p.strip_suffix('>')))
                .map(|p| format!(":{}", p.split([':', '.']).next().unwrap_or(p)))
                .unwrap_or_else(|| s.to_owned())
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn strings(text: &str) -> Vec<&str> {
    text.split('"').skip(1).step_by(2).collect()
}

/// Paths and method of a Spring mapping annotation's arguments.
fn spring_arguments(args: &str, default: &str) -> (String, Vec<String>) {
    let mut method = default.to_owned();
    let mut paths = vec![];
    let mut depth = 0;
    let mut start = 0;
    let mut parts = vec![];
    for (i, c) in args.char_indices() {
        match c {
            '{' | '(' | '[' => depth += 1,
            '}' | ')' | ']' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(&args[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    parts.push(&args[start..]);
    for part in parts {
        match part.split_once('=') {
            Some((key, value)) if matches!(key.trim(), "value" | "path") => paths.extend(strings(value).into_iter().map(str::to_owned)),
            Some((key, value)) if key.trim() == "method" => {
                if let Some(m) = value.split(['.', ',', '}', ' ']).map(str::trim).find(|w| {
                    matches!(*w, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS")
                }) {
                    method = m.to_owned();
                }
            }
            Some(_) => {}
            None => paths.extend(strings(part).into_iter().map(str::to_owned)),
        }
    }
    if paths.is_empty() {
        paths.push(String::new());
    }
    (method, paths)
}

fn spring(file: &str, text: &str) -> Vec<Route> {
    let mut routes = vec![];
    let mut controller = false;
    let mut class = String::new();
    let mut prefixes: Vec<String> = vec![String::new()];
    let mut pending: Vec<(String, Vec<String>, usize)> = vec![];
    let mut annotation_prefix: Option<Vec<String>> = None;
    for (n, line) in lines(text, false) {
        if line.starts_with("@RestController") || line.starts_with("@Controller") {
            controller = true;
            class.clear();
            annotation_prefix = None;
            continue;
        }
        if let Some((annotation, default)) = SPRING.iter().find(|(a, _)| {
            line.strip_prefix(a).is_some_and(|rest| rest.is_empty() || rest.starts_with('('))
        }) {
            let args = line[annotation.len()..].trim_start_matches('(');
            let args = args.rsplit_once(')').map_or(args, |(a, _)| a);
            let (method, paths) = spring_arguments(args, default);
            if controller && class.is_empty() {
                annotation_prefix = Some(paths);
            } else if !class.is_empty() {
                pending.push((method, paths, n));
            }
            continue;
        }
        if controller && class.is_empty() {
            if let Some(name) = line.split_whitespace().skip_while(|w| *w != "class").nth(1) {
                class = name.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                prefixes = annotation_prefix.take().unwrap_or_else(|| vec![String::new()]);
            }
            continue;
        }
        if pending.is_empty() || line.starts_with('@') {
            continue;
        }
        let Some((head, _)) = line.split_once('(') else { continue };
        let name = head.split_whitespace().last().unwrap_or("").trim_start_matches("fun").trim();
        let name: String = name.chars().filter(|c| c.is_alphanumeric() || *c == '_').collect();
        for (method, paths, line) in pending.drain(..) {
            for prefix in &prefixes {
                for path in &paths {
                    let full = parameters(&join(prefix, path));
                    routes.push(route(file, line, &method, &full, format!("{class}.{name}"), "spring"));
                }
            }
        }
    }
    routes
}

fn go(project: &Project, file: &str, text: &str) -> Vec<Route> {
    let mut routes = vec![];
    let http = active(project, file, "go-http") && go_imports(text, "net/http");
    let upper = (active(project, file, "gin") && go_imports(text, "github.com/gin-gonic/gin"))
        || (active(project, file, "echo") && go_imports(text, "github.com/labstack/echo"));
    let chi = active(project, file, "chi") && go_imports(text, "github.com/go-chi/chi");
    let mut groups = BTreeMap::<String, String>::new();
    let mut nested: Vec<(String, i32)> = vec![];
    let mut depth = 0i32;
    let handler = |rest: Option<&str>| -> String {
        rest.and_then(|r| r.trim_end_matches(')').rsplit(',').next())
            .map(|h| h.trim().trim_end_matches(')').to_owned())
            .filter(|h| h.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '.'))
            .unwrap_or_default()
    };
    for (n, line) in lines(text, false) {
        if upper && let Some(cap) = GO_GROUP.captures(line) {
            let parent = groups.get(&cap[2]).cloned().unwrap_or_default();
            groups.insert(cap[1].to_owned(), join(&parent, &cap[3]));
        }
        let prefix = nested.last().map(|(p, _)| p.clone()).unwrap_or_default();
        if chi && let Some(cap) = CHI_ROUTE.captures(line) {
            nested.push((join(&prefix, &cap[1]), depth + 1));
        }
        if http && let Some(cap) = GO_HTTP.captures(line) {
            let pattern = &cap[2];
            let (method, path) = match pattern.split_once(' ') {
                Some((m, p)) if m.chars().all(|c| c.is_ascii_uppercase()) => (m, p),
                _ => ("ALL", pattern),
            };
            // A pattern may start with a host, as in `example.com/x`.
            let path = path.find('/').map_or(path, |slash| &path[slash..]);
            routes.push(route(file, n, method, &parameters(&join(&prefix, path)), cap.get(3).map_or(String::new(), |h| h.as_str().into()), "go-http"));
        }
        if upper && let Some(cap) = GO_UPPER.captures(line) {
            let group = groups.get(&cap[1]).cloned().unwrap_or_default();
            let method = if &cap[2] == "Any" { "ALL" } else { &cap[2] };
            let style = if go_imports(text, "github.com/gin-gonic/gin") { "gin" } else { "echo" };
            routes.push(route(file, n, method, &parameters(&join(&group, &cap[3])), handler(cap.get(4).map(|m| m.as_str())), style));
        }
        if chi && let Some(cap) = CHI.captures(line) {
            let method = match &cap[2] {
                "HandleFunc" | "Handle" => "ALL".to_owned(),
                m => m.to_ascii_uppercase(),
            };
            routes.push(route(file, n, &method, &parameters(&join(&prefix, &cap[3])), handler(cap.get(4).map(|m| m.as_str())), "chi"));
        }
        for c in line.chars() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    while nested.last().is_some_and(|(_, d)| depth < *d) {
                        nested.pop();
                    }
                }
                _ => {}
            }
        }
    }
    routes
}

fn rust(project: &Project, file: &str, text: &str) -> Vec<Route> {
    let mut routes = vec![];
    if active(project, file, "axum") && text.contains("axum") {
        for (n, line) in lines(text, false) {
            let Some(cap) = AXUM.captures(line) else { continue };
            for method in AXUM_METHOD.captures_iter(&cap[2]) {
                let verb = if &method[1] == "any" { "ALL".to_owned() } else { method[1].to_ascii_uppercase() };
                routes.push(route(file, n, &verb, &parameters(&cap[1]), method[2].to_owned(), "axum"));
            }
        }
    }
    if active(project, file, "actix") && text.contains("actix_web") {
        let mut pending: Vec<(String, String, usize)> = vec![];
        for (n, line) in lines(text, false) {
            if let Some(cap) = ACTIX_ATTRIBUTE.captures(line) {
                pending.push((cap[1].to_ascii_uppercase(), cap[2].to_owned(), n));
                continue;
            }
            if let Some(cap) = ACTIX_ROUTE.captures(line) {
                routes.push(route(file, n, &cap[2].to_ascii_uppercase(), &parameters(&cap[1]), cap[3].to_owned(), "actix"));
            }
            if !pending.is_empty()
                && let Some(name) = FN_NAME.captures(line)
            {
                for (method, path, line) in pending.drain(..) {
                    routes.push(route(file, line, &method, &parameters(&path), name[1].to_owned(), "actix"));
                }
            }
        }
    }
    routes
}

/// Routes of the confirmed styles that need no syntax tree.
pub(super) fn routes(project: &Project, file: &str, text: &str) -> Vec<Route> {
    if has_extension(file, &["java", "kt"]) {
        if active(project, file, "spring") {
            return spring(file, text);
        }
    } else if file.ends_with(".go") {
        return go(project, file, text);
    } else if file.ends_with(".rs") {
        return rust(project, file, text);
    }
    vec![]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(routes: Vec<Route>) -> Vec<String> {
        routes.into_iter().map(|r| format!("{} {} {}", r.method, r.path, r.handler)).collect()
    }

    #[test]
    fn reads_spring_controllers() {
        let text = "@RestController\n@RequestMapping(\"/api/users\")\npublic class UserController {\n  @GetMapping(\"/{id}\")\n  public User get(@PathVariable Long id) {}\n  @PostMapping\n  public User create(@RequestBody User u) {}\n  @RequestMapping(value = \"/search\", method = RequestMethod.GET, produces = \"application/json\")\n  List<User> search() {}\n}\n";
        assert_eq!(show(spring("U.java", text)), [
            "GET /api/users/:id UserController.get",
            "POST /api/users UserController.create",
            "GET /api/users/search UserController.search",
        ]);
    }

    #[test]
    fn reads_axum_and_actix() {
        let text = "use axum::{Router, routing::{get, post}};\nlet app = Router::new()\n  .route(\"/users/{id}\", get(show).delete(remove))\n  .route(\"/health\", any(health));\n";
        let parsed: Vec<_> = lines(text, false).filter_map(|(_, l)| AXUM.captures(l).map(|c| c[1].to_owned())).collect();
        assert_eq!(parsed, ["/users/{id}", "/health"]);
        let actix = "use actix_web::{get, web};\n#[get(\"/items/{id}\")]\nasync fn item() {}\nApp::new().route(\"/ping\", web::get().to(ping))\n";
        let mut routes = vec![];
        for (n, line) in lines(actix, false) {
            if let Some(cap) = ACTIX_ROUTE.captures(line) {
                routes.push(format!("{n} {} {}", &cap[2], &cap[1]));
            }
        }
        assert_eq!(routes, ["4 get /ping"]);
    }

    #[test]
    fn spring_arguments_keep_paths_and_method_only() {
        assert_eq!(spring_arguments("path = {\"/a\", \"/b\"}, method = RequestMethod.PUT", "ALL"), ("PUT".into(), vec!["/a".into(), "/b".into()]));
        assert_eq!(spring_arguments("", "GET"), ("GET".into(), vec![String::new()]));
        assert_eq!(parameters("/a/{id:[0-9]+}/<name>"), "/a/:id/:name");
    }
}
