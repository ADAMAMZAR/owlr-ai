//! A reviewed Dart helper must still directly forward its named path and
//! builder parameters to a known route constructor in its current body.
use super::{field, literal};
use crate::map::{
    classify::Role,
    native::ident,
    registrations::{Hint, Kind},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Factory {
    pub hint: Hint,
    pub path: String,
    pub builder: String,
    pub name: Option<String>,
}

#[derive(Default)]
pub(super) struct Factories {
    definitions: BTreeMap<String, Vec<Factory>>,
    pub used: BTreeMap<Hint, usize>,
}

// Consume identifiers, comments and quoted literals in one pass. Calling
// the regex VM for every punctuation mark dominates large generated UIs.
pub(super) fn tokens(mut text: &str) -> Vec<&str> {
    let mut result = Vec::new();
    while !text.is_empty() {
        let b = text.as_bytes();
        let mut end = 1;
        match b[0] {
            b' ' | b'\t' | b'\r' | b'\n' | 11 | 12 => {
                text = &text[1..];
                continue;
            }
            b'/' if b.get(1) == Some(&b'/') => {
                text = text.split_once('\n').map_or("", |v| v.1);
                continue;
            }
            b'/' if b.get(1) == Some(&b'*') => {
                text = text[2..].split_once("*/").map_or("", |v| v.1);
                continue;
            }
            quote @ (b'\'' | b'"') => {
                while end < b.len() {
                    let ch = b[end];
                    end += 1;
                    if ch == quote {
                        break;
                    }
                    if ch == b'\\' && end < b.len() {
                        end += 1;
                    }
                }
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                while end < b.len() && (b[end].is_ascii_alphanumeric() || b[end] == b'_') {
                    end += 1;
                }
            }
            b'=' if b.get(1) == Some(&b'>') => end = 2,
            ch if !ch.is_ascii() => end = text.chars().next().unwrap().len_utf8(),
            _ => {}
        }
        result.push(&text[..end]);
        text = &text[end..];
    }
    result
}

#[test]
fn tokens_preserve_dart_declarations_and_skip_comments() {
    let pattern = regex_lite::Regex::new(
        r#"//[^\n]*|(?s:/\*.*?\*/)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[a-zA-Z_]\w*|=>|\S"#,
    )
    .unwrap();
    let code = "class A_1 { /* x */ String route = 'ç\\'ü'; // end\n build() => GoRoute(path: \"/users\"); }";
    let expected: Vec<_> = pattern
        .find_iter(code)
        .map(|m| m.as_str())
        .filter(|s| !s.starts_with("//") && !s.starts_with("/*"))
        .collect();
    assert_eq!(tokens(code), expected);
    assert_eq!(tokens("class A /* unreachable"), ["class", "A"]);
}

fn parse(file: &str, t: &[&str], go_router: bool, flutter: bool) -> Option<Factory> {
    let [name, "(", "{", rest @ ..] = t else {
        return None;
    };
    if !ident(name) || matches!(*name, "GoRoute" | "FFRoute") {
        return None;
    }
    let close = rest.iter().take(80).position(|k| *k == "}")?;
    let mut keys = BTreeSet::new();
    for declaration in rest[..close].split(|k| *k == ",").filter(|d| !d.is_empty()) {
        let key = *declaration.last()?;
        if !ident(key) || !keys.insert(key) || !declaration.iter().all(|v| ident(v) || *v == "?") {
            return None;
        }
    }
    let (body, block) = match &rest[close + 1..] {
        [")", "=>", body @ ..] => (body, false),
        [")", "{", "return", body @ ..] => (body, true),
        _ => return None,
    };
    let args = match body {
        ["GoRoute", "(", args @ ..] if go_router => args,
        ["FFRoute", "(", args @ ..] if flutter => args,
        _ => return None,
    };
    let end = args.iter().take(96).position(|v| *v == ")")?;
    if args.get(end + 1) != Some(&";")
        || (block && args.get(end + 2) != Some(&"}"))
        || args[..end]
            .iter()
            .any(|t| matches!(*t, "(" | "{" | "[" | "."))
    {
        return None;
    }
    let forwarded = |key| {
        if args[..end]
            .windows(2)
            .filter(|pair| *pair == [key, ":"])
            .count()
            != 1
        {
            return None;
        }
        let value = field(&args[..end], key)?;
        let [v] = value.as_slice() else { return None };
        keys.contains(v).then(|| v.to_string())
    };
    let path = forwarded("path")?;
    let builder = forwarded("builder")?;
    if path == builder {
        return None;
    }
    let hint = Hint {
        kind: Kind::Page,
        file: file.into(),
        name: name.to_string(),
    };
    hint.valid().then(|| Factory {
        hint,
        path,
        builder,
        name: forwarded("name"),
    })
}

impl Factories {
    pub(super) fn discover(p: &Project, setup: bool) -> Self {
        let mut result = Self::default();
        for (file, body) in &p.texts {
            if !file.ends_with(".dart")
                || p.roles.get(file) != Some(&Role::Source)
                || (!setup
                    && !p
                        .config
                        .registrations
                        .iter()
                        .any(|h| h.kind == Kind::Page && &h.file == file))
                || !(body.contains("GoRoute") || body.contains("FFRoute"))
            {
                continue;
            }
            let t = tokens(body);
            let imports = |pkg: &str| {
                t.windows(3).any(|w| {
                    w[0] == "import"
                        && w[2] == ";"
                        && literal(w[1]).is_some_and(|v| v.starts_with(pkg))
                })
            };
            let go_router = imports("package:go_router/");
            let flutter = imports("package:flutter/");
            if !go_router && !flutter {
                continue;
            }
            let mut depth = 0usize;
            for (i, &token) in t.iter().enumerate() {
                if depth == 0
                    && t.get(i + 1) == Some(&"(")
                    && t.get(i + 2) == Some(&"{")
                    && let Some(factory) = parse(file, &t[i..], go_router, flutter)
                    && (setup || p.config.registrations.contains(&factory.hint))
                {
                    result
                        .definitions
                        .entry(token.into())
                        .or_default()
                        .push(factory);
                }
                match token {
                    "(" | "{" | "[" => depth += 1,
                    ")" | "}" | "]" => depth = depth.saturating_sub(1),
                    _ => {}
                }
            }
        }
        result
    }

    pub(super) fn empty(&self) -> bool {
        self.definitions.is_empty()
    }

    pub(super) fn possible(&self, body: &str) -> bool {
        if self.definitions.len() <= 8 {
            return self.definitions.keys().any(|name| body.contains(name));
        }
        body.split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .any(|token| !token.is_empty() && self.definitions.contains_key(token))
    }

    pub(super) fn resolve(
        &self,
        p: &Project,
        file: &str,
        visible: &BTreeSet<String>,
        key: &str,
    ) -> Option<&Factory> {
        let mut eligible = self.definitions.get(key)?.iter().filter(|f| {
            let from = &f.hint.file;
            visible.contains(from)
                && p.owner(file) == p.owner(from)
                && (!key.starts_with('_') || file == from)
        });
        let only = eligible.next()?;
        eligible.next().is_none().then_some(only)
    }
}
