//! Structural HTTP wrapper recognition. Identifiers can be selected at setup,
//! but a literal method and path in the same argument list are always required.
use super::{
    model::{ClientCall, Model},
    native::ident,
    scan::{self, Project},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Wrapper {
    pub file: String,
    pub callee: String,
    pub method_key: String,
    pub path_key: String,
}

impl Wrapper {
    pub fn valid(&self) -> bool {
        [&self.callee, &self.method_key, &self.path_key]
            .iter()
            .all(|n| n.len() <= 64 && ident(n))
            && self.method_key != self.path_key
    }

    fn standard(&self) -> bool {
        let normalize = |s: &str| s.replace('_', "").to_ascii_lowercase();
        matches!(
            normalize(&self.path_key).as_str(),
            "url" | "apiurl" | "path" | "endpoint" | "uri" | "requesturl"
        ) && matches!(
            normalize(&self.method_key).as_str(),
            "method" | "httpmethod" | "calltype" | "requestmethod" | "verb"
        )
    }
}

fn path(raw: &str) -> Option<String> {
    // Drop a variable base URL, never copy a host, query, token or expression into the snapshot.
    let mut raw = raw.split(['?', '#']).next()?.trim();
    if let Some(base) = raw.strip_prefix('$') {
        if let Some(braces) = base.strip_prefix('{') {
            let (expr, tail) = braces.split_once('}')?;
            if expr.is_empty() || expr.contains(['{', '/']) {
                return None;
            }
            raw = tail;
        } else {
            let (name, _) = base.split_once('/')?;
            if !ident(name) {
                return None;
            }
            raw = &base[name.len()..];
        }
    }
    if !raw.starts_with('/')
        || raw.starts_with("//")
        || raw.contains(['\\', '\n', '\r'])
        || raw.len() > 1024
    {
        return None;
    }
    let mut segments = vec![];
    for s in raw.trim_end_matches('/').split('/').skip(1) {
        if let Some(name) = s.strip_prefix('$') {
            if !ident(name)
                && !(name.starts_with('{')
                    && name.ends_with('}')
                    && !name[1..name.len() - 1].contains(['{', '}']))
            {
                return None;
            }
            segments.push("*");
        } else if s.is_empty()
            || s.contains(['$', '{', '}', '*', ' ', ':'])
            || matches!(s, "." | "..")
        {
            return None;
        } else {
            segments.push(s);
        }
    }
    if !segments.iter().any(|s| *s != "*") {
        return None;
    }
    Some(format!("/{}", segments.join("/")))
}

#[derive(Default)]
struct Args<'a> {
    close: u8,
    function: &'a str,
    line: usize,
    tokens: Vec<&'a str>,
    methods: Vec<(&'a str, String)>,
    paths: Vec<(&'a str, String)>,
}

impl<'a> Args<'a> {
    fn argument(&mut self) {
        if let [key, ":" | "=", value @ ..] = self.tokens.as_slice()
            && ident(key)
            && value.len() <= 9
        {
            let literal = |s: &'a str| {
                (s.len() >= 2 && s.starts_with(['\'', '"', '\u{60}'])).then(|| &s[1..s.len() - 1])
            };
            if let [s] = value
                && let Some(p) = literal(s).and_then(path)
            {
                self.paths.push((key, p));
            } else {
                let method = match value {
                    [s] => literal(s),
                    [.., ".", s]
                        if value
                            .iter()
                            .enumerate()
                            .all(|(i, t)| if i % 2 == 0 { ident(t) } else { *t == "." }) =>
                    {
                        Some(*s)
                    }
                    _ => None,
                };
                if let Some(verb) = method.map(str::to_ascii_uppercase)
                    && matches!(
                        verb.as_str(),
                        "GET" | "POST" | "PUT" | "DELETE" | "PATCH" | "HEAD" | "OPTIONS"
                    )
                {
                    self.methods.push((key, verb));
                }
            }
        }
        self.tokens.clear();
    }
}

fn visit(file: &str, text: &str, mut emit: impl FnMut(Wrapper, ClientCall)) {
    if (!scan::is_code(file) && !file.ends_with(".py") && !file.ends_with(".dart"))
        || !text.contains('/')
        || !text.contains('(')
    {
        return;
    }
    let python = file.ends_with(".py");
    let bytes = text.as_bytes();
    let mut stack = Vec::<Args>::new();
    let (mut i, mut line, mut last) = (0, 1, "");
    while i < bytes.len() {
        let start = i;
        let c = bytes[i];
        i += 1;
        if c.is_ascii_whitespace() {
            line += usize::from(c == b'\n');
            continue;
        }
        if (python && c == b'#') || (!python && c == b'/' && bytes.get(i) == Some(&b'/')) {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if !python && c == b'/' && bytes.get(i) == Some(&b'*') {
            let Some(end) = text[i + 1..].find("*/") else {
                return;
            };
            i += end + 3;
            line += bytes[start..i].iter().filter(|&&b| b == b'\n').count();
            continue;
        }
        if matches!(c, b'\'' | b'"' | 96) {
            let triple =
                (python || file.ends_with(".dart")) && bytes.get(i..i + 2) == Some(&[c, c]);
            if triple {
                i += 2;
            }
            loop {
                if i >= bytes.len() {
                    return;
                }
                let b = bytes[i];
                i += 1;
                line += usize::from(b == b'\n');
                if b == b'\\' {
                    i += 1;
                    continue;
                }
                if b == c {
                    if !triple {
                        break;
                    }
                    if bytes.get(i..i + 2) == Some(&[c, c]) {
                        i += 2;
                        break;
                    }
                }
            }
            if triple {
                last = "";
                continue;
            }
        } else if c.is_ascii_alphanumeric() || c == b'_' {
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
        } else if c >= 128 {
            i = start + text[start..].chars().next().unwrap().len_utf8();
        }
        let token = &text[start..i];
        match c {
            b'(' | b'[' | b'{' => {
                if stack.len() >= 128 {
                    return;
                }
                let mut function = if c == b'(' && ident(last) { last } else { "" };
                if let Some(parent) = stack.last_mut() {
                    // A JS request helper may take a single options object.
                    if c == b'{' && last == "(" {
                        function = parent.function;
                    }
                    if parent.tokens.len() < 12 {
                        parent.tokens.push("?");
                    }
                }
                stack.push(Args {
                    function,
                    line,
                    close: match c {
                        b'(' => b')',
                        b'[' => b']',
                        _ => b'}',
                    },
                    ..Default::default()
                });
            }
            b')' | b']' | b'}' => {
                if let Some(mut args) = stack.pop() {
                    if c != args.close {
                        stack.clear();
                    } else if !args.function.is_empty() {
                        args.argument();
                        if let ([(mk, method)], [(pk, path)]) =
                            (args.methods.as_slice(), args.paths.as_slice())
                        {
                            let wrapper = Wrapper {
                                file: file.into(),
                                callee: args.function.into(),
                                method_key: mk.to_string(),
                                path_key: pk.to_string(),
                            };
                            if wrapper.valid() {
                                emit(
                                    wrapper,
                                    ClientCall {
                                        file: file.into(),
                                        line: args.line,
                                        method: method.clone(),
                                        path: path.clone(),
                                        route: None,
                                    },
                                );
                            }
                        }
                    }
                }
            }
            b',' => {
                if let Some(a) = stack.last_mut() {
                    a.argument();
                }
            }
            _ => {
                if let Some(a) = stack.last_mut()
                    && !a.function.is_empty()
                    && a.tokens.len() < 12
                {
                    a.tokens.push(token);
                }
            }
        }
        last = token;
    }
}

pub(super) fn parse(file: &str, text: &str) -> Option<Vec<(Wrapper, ClientCall)>> {
    let mut requests = vec![];
    visit(file, text, |wrapper, call| requests.push((wrapper, call)));
    (!requests.is_empty()).then_some(requests)
}

pub(super) fn candidates(project: &Project) -> Vec<(Wrapper, usize)> {
    let mut counts = BTreeMap::<Wrapper, usize>::new();
    for (file, calls) in &project.requests {
        if file.len() > 150 || !super::config::safe_path(file) {
            continue;
        }
        for (w, _) in calls {
            if !w.standard() {
                *counts.entry(w.clone()).or_default() += 1
            }
        }
    }
    let mut entries: Vec<_> = counts.into_iter().collect();
    // Every signature reaches the review. Pagination bounds each request.
    entries.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    entries
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    let hints = project.config.http_wrappers.iter().collect::<BTreeSet<_>>();
    for (w, call) in project.requests.values().flatten() {
        if (w.standard() || hints.contains(w)) && w.callee != "fetch" {
            model.possible_calls.push(call.clone());
        }
    }
    model.possible_calls.sort();
    model.possible_calls.dedup();
}

type Templates<'a, T> = BTreeMap<(&'a str, usize), Vec<(&'a str, usize, T)>>;

/// Index per method and segment count. Resolve literals before templates,
/// rejecting duplicate declarations and equally specific matches.
pub(super) struct Endpoints<'a, T> {
    exact: BTreeMap<(&'a str, &'a str), Option<T>>,
    templates: Templates<'a, T>,
}
impl<'a, T: Copy> Endpoints<'a, T> {
    pub fn new() -> Self {
        Self {
            exact: BTreeMap::new(),
            templates: BTreeMap::new(),
        }
    }
    pub fn add(&mut self, method: &'a str, path: &'a str, value: T) {
        let n = path
            .split('/')
            .filter(|s| s.starts_with([':', '[']))
            .count();
        if n == 0 {
            self.exact
                .entry((method, path))
                .and_modify(|v| *v = None)
                .or_insert(Some(value));
        } else {
            self.templates
                .entry((method, path.matches('/').count()))
                .or_default()
                .push((path, n, value));
        }
    }
    pub fn find(&self, method: &str, path: &str) -> Option<T> {
        self.lookup(method, path).ok().flatten()
    }
    // Distinguish an ambiguous match from no declaration when checking
    // alternatives for a dynamic workspace prefix.
    pub fn lookup(&self, method: &str, path: &str) -> Result<Option<T>, ()> {
        if !path.starts_with('/') || path.contains([':', '[', '{']) {
            return Err(());
        }
        if let Some(v) = self.exact.get(&(method, path)) {
            return v.map(Some).ok_or(());
        }
        let (mut best, mut score) = (None, usize::MAX);
        let Some(templates) = self.templates.get(&(method, path.matches('/').count())) else {
            return Ok(None);
        };
        for &(pattern, n, value) in templates {
            if n > score || !scan::path_matches(pattern, path) {
                continue;
            }
            best = if score == n { None } else { Some(value) };
            score = n;
        }
        if score != usize::MAX && best.is_none() {
            Err(())
        } else {
            Ok(best)
        }
    }
}

pub(super) fn resolve(model: &mut Model) {
    let mut index = Endpoints::new();
    for route in &model.routes {
        if route.http_target() {
            index.add(&route.method, &route.path, route);
        }
    }
    for call in &mut model.possible_calls {
        call.route = index
            .find(&call.method, &call.path)
            .map(|route| route.key());
    }
}
