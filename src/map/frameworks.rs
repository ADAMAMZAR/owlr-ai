//! Structural declarations only. Do not equate every Dart file with a page,
//! every decorator with an endpoint or a database import with a table.
use super::{
    model::{ClientCall, Model, Route},
    native::{lines, quoted},
    scan::{Project, normalize_target},
};
use regex_lite::Regex;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};

static REQUEST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"^(?:(?:final |var |const |let )?\w+\s*=\s*|return )?(?:await )?([a-zA-Z_]\w*)\.(get|put|post|delete|patch|head)\(\s*(?:Uri\.parse\(\s*)?"
).unwrap()
});

fn argument(args: &str) -> Option<&str> {
    let args = args.trim_start();
    let value = quoted(args)?;
    args[value.len() + 2..]
        .trim_start()
        .starts_with([',', ')'])
        .then_some(value)
}

fn request(
    file: &str,
    line: usize,
    code: &str,
    calls: &mut Vec<ClientCall>,
    imported: impl Fn(&str) -> bool,
) {
    if let Some((name, call)) = literal_request(file, line, code)
        && matches!(name, "http" | "requests" | "httpx")
        && imported(name)
    {
        calls.push(call);
    }
}

pub(super) fn literal_request<'a>(
    file: &str,
    line: usize,
    code: &'a str,
) -> Option<(&'a str, ClientCall)> {
    if !code.contains('.') || !code.contains('(') { return None; }
    let caps = REQUEST.captures(code)?;
    let literal = argument(&code[caps[0].len()..])?;
    if !literal.starts_with('/') || literal.starts_with("//") || literal.contains('$') {
        return None;
    }
    Some((
        caps.get(1)?.as_str(),
        ClientCall {
            file: file.into(),
            line,
            method: caps[2].to_ascii_uppercase(),
            path: normalize_target(literal)?,
            route: None,
        },
    ))
}

fn python(file: &str, text: &str, model: &mut Model) {
    let mut imported = BTreeSet::new();
    for (n, line) in lines(text, true) {
        if line.starts_with("from ") || line.starts_with("import ") {
            let Some(name) = line
                .split_whitespace()
                .nth(1)
                .and_then(|s| s.split('.').next())
            else {
                continue;
            };
            imported.insert(name);
        }
        if imported.contains("requests") || imported.contains("httpx") {
            request(file, n, line, &mut model.client_calls, |name| {
                imported.contains(name)
            });
        }
        if let Some((_, expr)) = line.split_once('=') {
            let expr = expr.trim();
            for (package, constructor, name) in [
                ("pymongo", "MongoClient", "MongoDB"),
                ("motor", "AsyncIOMotorClient", "MongoDB"),
                ("redis", "Redis", "Redis"),
            ] {
                if imported.contains(package)
                    && expr.split_once('(').is_some_and(|(path, _)| {
                        path == constructor
                            || (path.starts_with(&format!("{package}."))
                                && path.ends_with(&format!(".{constructor}")))
                    })
                {
                    model
                        .resources
                        .entry(file.to_string())
                        .or_default()
                        .insert(name.into());
                }
            }
        }
    }
}

// Resolve only paths reachable from a real FastAPI app through static mounts.
// Each child inherits the include prefix and its own APIRouter prefix.
fn endpoints(project: &Project, model: &mut Model, routes: &mut Vec<Route>) {
    use super::{
        api_access::{self, Access},
        router,
    };
    use std::collections::VecDeque;
    // include_router copies declarations at the call site. Source lines can
    // only be compared within a module, including for nested routers.
    struct Include {
        child: String,
        path: String,
        guards: Access,
        suggested: bool,
        line: usize,
        local: bool,
    }
    let mut mounts = BTreeMap::<String, Vec<Include>>::new();
    let mut prefixes = BTreeMap::<String, BTreeMap<String, (Access, bool, usize)>>::new();
    let mut visit = VecDeque::new();
    for (file, unit) in &project.python {
        for app in &unit.apps {
            visit.push_back((
                format!("{file}#{app}"),
                String::new(),
                api_access::scope(project, file, app),
                false,
                usize::MAX,
                Vec::<String>::new(),
            ));
        }
        for mount in &unit.mounts {
            let Some((source, name, hinted)) = router::binding(project, file, &mount.child) else {
                continue;
            };
            let Some(prefix) = mount
                .prefix
                .as_ref()
                .and_then(|v| router::resolve(project, file, v))
            else {
                continue;
            };
            let Some(own) = project
                .python
                .get(&source)
                .and_then(|u| u.routers.get(&name))
                .and_then(Option::as_ref)
                .and_then(|v| router::resolve(project, &source, v))
            else {
                continue;
            };
            let mut guards = api_access::trace(project, file, &mount.requirements);
            guards.extend(&api_access::scope(project, &source, &name));
            mounts
                .entry(format!("{file}#{}", mount.parent))
                .or_default()
                .push(Include {
                    child: format!("{source}#{name}"),
                    path: format!("{}{own}", prefix.trim_end_matches('/')),
                    guards,
                    suggested: hinted || mount.hinted || project.python[&source].review.routers.contains(&name),
                    line: mount.line,
                    local: source == *file,
                });
        }
    }
    while let Some((id, prefix, access, hinted, until, mut ancestors)) = visit.pop_front() {
        let known = prefixes.entry(id.clone()).or_default();
        if ancestors.len() > 16
            || known.len() >= 64
            || ancestors.contains(&id)
            || known.get(&prefix).is_some_and(|(_, old, limit)| {
                if *old == hinted { *limit >= until } else { !old }
            })
        {
            continue;
        }
        known.insert(prefix.clone(), (access.clone(), hinted, until));
        let Some(children) = mounts.get(&id) else {
            continue;
        };
        ancestors.push(id);
        for include in children {
            if include.line <= until && prefix.len() + include.path.len() <= 1024 {
                let mut inherited = access.clone();
                if !hinted && !include.suggested {
                    inherited.extend(&include.guards);
                } else {
                    inherited = Access::default();
                }
                visit.push_back((
                    include.child.clone(),
                    format!("{}{}", prefix.trim_end_matches('/'), include.path),
                    inherited,
                    hinted || include.suggested,
                    if include.local { include.line } else { usize::MAX },
                    ancestors.clone(),
                ));
            }
        }
    }
    for (file, unit) in &project.python {
        if !super::extractors::active(project, file, "fastapi") {
            continue;
        }
        for e in &unit.endpoints {
            model.sources.insert("fastapi".into());
            let mut declared = api_access::handler(project, file, &e.handler, &e.details);
            let receiver_file = e.receiver_file.as_ref().unwrap_or(file);
            // Router-level evidence is local even if a parent mount is only a hint.
            declared.extend(&api_access::scope(project, receiver_file, &e.receiver));
            let mut emit = |prefix: &str, source: &str, inherited: &Access, mount_hint| {
                let raw = format!("{}{}", prefix.trim_end_matches('/'), e.path);
                let Some(path) = super::routes::fastapi::static_path(&raw) else {
                    return;
                };
                let mut access = declared.clone();
                access.extend(inherited);
                routes.push(Route {
                    line: Some(e.line),
                    protocol: e.protocol.map(str::to_owned),
                    file: file.clone(),
                    handler: e.handler.clone(),
                    method: e.method.clone(),
                    path,
                    source: source.into(),
                    access,
                    mount_hint,
                });
            };
            let mut exposed = false;
            if let Some(paths) = prefixes.get(&format!("{receiver_file}#{}", e.receiver)) {
                for (prefix, (inherited, hinted, until)) in paths {
                    if receiver_file == file && e.line > *until {
                        continue;
                    }
                    exposed = true;
                    // The existing unresolved source keeps assisted paths out of HTTP matching.
                    emit(
                        prefix,
                        if *hinted {
                            "fastapi-router"
                        } else if e.registration {
                            "fastapi-registration"
                        } else {
                            "fastapi"
                        },
                        inherited,
                        *hinted,
                    );
                }
            }
            if !exposed && let Some(own) = project.python[receiver_file].routers.get(&e.receiver) {
                let local = own
                    .as_ref()
                    .and_then(|v| router::resolve(project, receiver_file, v))
                    .unwrap_or_default();
                emit(&local, "fastapi-router", &Access::default(), false);
            }
        }
    }
}

fn dart_requests(project: &Project, model: &mut Model) {
    for (file, text) in &project.texts {
        if !file.ends_with(".dart") { continue; }
        let mut http = false;
        for (n, line) in lines(text, false) {
            if let Some(spec) = line.strip_prefix("import ").and_then(quoted) {
                http |= spec.starts_with("package:http/");
            }
            if http {
                request(file, n, line, &mut model.client_calls, |name| name == "http");
            }
        }
    }
}

pub fn scan(project: &Project, model: &mut Model, routes: &mut Vec<Route>) {
    scan_http(project, model, routes);
    let flutter = project.texts.keys().any(|f| f.ends_with(".dart") && super::extractors::active(project, f, "flutter"));
    if flutter {
        super::flutter::scan(project, model);
    }
}

pub(super) fn scan_http(project: &Project, model: &mut Model, routes: &mut Vec<Route>) {
    endpoints(project, model, routes);
    for (file, text) in &project.texts {
        if file.ends_with(".py") {
            python(file, text, model);
        }
    }
    dart_requests(project, model);
}
