//! API declarations in code and the HTTP requests that reach them.

use super::{
    model::{ClientCall, Route},
    pages::app_path,
    scan::{Project, is_identifier, normalize_target, path_matches, string_at},
};

pub(super) mod fastapi;
pub(super) mod js;

const NEST_METHODS: &[(&str, &str)] = &[
    ("@Get(", "GET"),
    ("@Post(", "POST"),
    ("@Put(", "PUT"),
    ("@Patch(", "PATCH"),
    ("@Delete(", "DELETE"),
    ("@Head(", "HEAD"),
    ("@Options(", "OPTIONS"),
    ("@All(", "ALL"),
];
const HTTP_METHODS: &[&str] = &["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/// Next.js handlers a file declares, where the style applies. NestJS and
/// router libraries are read from syntax trees in `typescript.rs`.
pub fn scan(project: &Project, file: &str, text: &str) -> Vec<Route> {
    if super::extractors::active(project, file, "next") {
        next_handlers(project, file, text)
    } else {
        vec![]
    }
}

/// Method decorators in a file, for the style proposal. The proposal only
/// counts them. `typescript.rs` reads them.
pub(super) fn nest_methods(text: &str) -> usize {
    NEST_METHODS.iter().map(|(d, _)| text.matches(d).count()).sum()
}

pub(super) fn is_next_handler(project: &Project, file: &str) -> bool {
    let Some(rest) = project.package_of(file).filter(|p| p.next).and_then(|p| p.relative(file)) else { return false };
    let rest = rest.strip_prefix("src/").unwrap_or(rest);
    rest.strip_prefix("app/")
        .map(|inside| inside.rsplit('/').next().unwrap_or(inside))
        .is_some_and(|name| name.split('.').next() == Some("route"))
}

/// Next.js App Router handlers: `app/**/route.ts` exporting `GET`, `POST`, …
fn next_handlers(project: &Project, file: &str, text: &str) -> Vec<Route> {
    let Some(rest) = project.package_of(file).filter(|p| p.next).and_then(|p| p.relative(file)) else { return Vec::new() };
    let rest = rest.strip_prefix("src/").unwrap_or(rest);
    let Some(inside) = rest.strip_prefix("app/") else { return Vec::new() };
    let (dir, name) = inside.rsplit_once('/').unwrap_or(("", inside));
    if name.split('.').next() != Some("route") {
        return Vec::new();
    }
    let path = app_path(dir)
        .split('/')
        .map(|s| match s.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            Some(param) => format!(":{}", param.trim_start_matches("...")),
            None => s.to_string(),
        })
        .collect::<Vec<_>>()
        .join("/");
    let path = if path.is_empty() { "/".to_string() } else { path };
    HTTP_METHODS
        .iter()
        .filter_map(|m| {
            let prefixes = ["export async function ", "export function ", "export const "].map(|p| format!("{p}{m}"));
            let line = text.lines().position(|l| prefixes.iter().any(|p| l.trim().strip_prefix(p)
                .is_some_and(|tail| !tail.starts_with(is_identifier))))?;
            Some(Route {
                line: Some(line + 1),
                protocol: None,
                method: m.to_string(),
                path: path.clone(),
                handler: format!("{file}#{m}"),
                file: file.to_string(),
                source: "scan".to_string(),
                access: Default::default(),
                mount_hint: false,
            })
        })
        .collect()
}

/// `fetch(url, { method })` calls whose URL is a path on some API.
pub fn client_calls(file: &str, text: &str) -> Vec<ClientCall> {
    let mut calls = Vec::new();
    let (mut previous, mut line) = (0, 1);
    for (at, _) in text.match_indices("fetch(") {
        if text[..at].ends_with(|c: char| is_identifier(c) || c == '.') && !text[..at].ends_with("window.") {
            continue;
        }
        let start = at + "fetch(".len();
        let start = start + text[start..].len() - text[start..].trim_start().len();
        let Some((raw, after)) = string_at(text, start) else { continue };
        let Some(path) = normalize_target(raw) else { continue };
        let end = call_end(text, after);
        let method = text[after..end]
            .find("method:")
            .and_then(|m| {
                let value = after + m + "method:".len();
                let value = value + text[value..].len() - text[value..].trim_start().len();
                string_at(text, value).map(|(s, _)| s.to_ascii_uppercase())
            })
            .unwrap_or_else(|| "GET".to_string());
        line += text[previous..at].matches('\n').count();
        previous = at;
        calls.push(ClientCall { file: file.to_string(), line, method, path, route: None });
    }
    calls
}

/// Links each call to the route it requests.
pub fn resolve_calls(calls: &mut [ClientCall], routes: &[Route]) {
    for call in calls {
        let mut best = None;
        let mut score = usize::MAX;
        let mut ambiguous = false;
        for route in routes.iter().filter(|r| {
            r.http_target()
                && (r.method == call.method || r.method == "ALL")
                && path_matches(&r.path, &call.path)
        }) {
            let specificity = route.path.matches(':').count();
            if specificity < score {
                best = Some(route);
                score = specificity;
                ambiguous = false;
            } else if specificity == score && best.is_some_and(|r| r.file != route.file) {
                ambiguous = true;
            }
        }
        call.route = best.filter(|_| !ambiguous).map(Route::key);
    }
}

/// Offset of the parenthesis that closes the call whose arguments continue at `from`.
fn call_end(text: &str, from: usize) -> usize {
    let mut depth = 1;
    let mut chars = text[from..].char_indices();
    while let Some((i, c)) = chars.next() {
        match c {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return from + i;
                }
            }
            '\'' | '"' | '`' => {
                for (_, d) in chars.by_ref() {
                    if d == c {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    text.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn nest(file: &str, text: &str) -> Vec<Route> {
        super::super::typescript::nest_routes(file, text)
    }

    #[test]
    fn reads_nest_controllers() {
        let text = "@Controller('cart')\nexport class CartController {\n  @Get()\n  get() {}\n\n  @Delete('items/:id')\n  @HttpCode(204)\n  async removeItem(@Param('id') id: number) {}\n}\n@Controller()\nexport class UsersController {\n  @Get('me')\n  me() {}\n}\n";
        let routes: Vec<_> = nest("c.ts", text).into_iter().map(|r| format!("{} {} {}", r.method, r.path, r.handler)).collect();
        assert_eq!(routes, ["GET /cart CartController.get", "DELETE /cart/items/:id CartController.removeItem", "GET /me UsersController.me"]);
    }

    #[test]
    fn resolves_the_first_most_specific_route() {
        let routes = nest("a.ts", "@Controller('users')\nclass Users {\n@Get(':id')\nbyId() {}\n@All('me')\nme() {}\n@Get('me')\ngetMe() {}\n}");
        let mut calls = client_calls("b.ts", "fetch('/users/me'); fetch('/users/1');\nfetch('other');\nfetch('/missing')");
        resolve_calls(&mut calls, &routes);
        assert_eq!(calls[0].route.as_deref(), Some("ALL /users/me"));
        assert_eq!(calls[1].route.as_deref(), Some("GET /users/:id"));
        assert_eq!(calls[2].line, 3);
        assert_eq!(calls[2].route, None);
    }

    #[test]
    fn reads_fetch_calls() {
        let text = "await fetch(`${API}/cart/items/${id}`, {\n  method: 'DELETE',\n  headers: h(),\n});\nconst r = await fetch(`${API}/products`, { cache: 'no-store' });\nprefetch('/x');";
        let calls: Vec<_> = client_calls("a.ts", text).into_iter().map(|c| format!("{} {} {}", c.line, c.method, c.path)).collect();
        assert_eq!(calls, ["1 DELETE /cart/items/*", "5 GET /products"]);
    }
}
