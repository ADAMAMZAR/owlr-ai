//! A small reader for JavaScript and TypeScript declarations: tokens with
//! their matching brackets, imports, object literals and decorated classes.
//! Nothing is evaluated. Code it does not understand is skipped.

use super::scan::Project;
use std::{
    cell::OnceCell,
    collections::BTreeMap,
    ops::Range,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    /// An identifier, a keyword or a number.
    Word,
    /// A quoted string, without its quotes.
    Text,
    /// A template literal, without its backticks.
    Template,
    Punct,
}

#[derive(Debug, Clone)]
pub(super) struct Token<'a> {
    pub text: &'a str,
    pub kind: Kind,
    pub line: usize,
    /// The matching bracket. Zero when there is none.
    pair: usize,
}

impl Token<'_> {
    pub fn is(&self, punct: &str) -> bool {
        self.kind == Kind::Punct && self.text == punct
    }
    pub fn word(&self, word: &str) -> bool {
        self.kind == Kind::Word && self.text == word
    }
    fn name(&self) -> bool {
        self.kind == Kind::Word && !self.text.starts_with(|c: char| c.is_ascii_digit())
    }
}

#[derive(Default)]
pub(super) struct Source<'a> {
    pub t: Vec<Token<'a>>,
    /// Local name → module and exported name. `*` is the module itself.
    pub imports: BTreeMap<&'a str, (&'a str, &'a str)>,
}

#[derive(Debug, Clone)]
pub(super) struct Entry<'a> {
    pub key: &'a str,
    pub line: usize,
    pub value: Range<usize>,
}

#[derive(Debug, Clone)]
pub(super) struct Decorator {
    pub path: String,
    /// The index of the opening parenthesis.
    pub open: Option<usize>,
}

#[derive(Debug)]
pub(super) struct Member<'a> {
    pub name: &'a str,
    pub line: usize,
    pub optional: bool,
    pub ty: String,
    pub decorators: Vec<Decorator>,
}

#[derive(Debug)]
pub(super) struct Class<'a> {
    pub name: &'a str,
    pub line: usize,
    pub base: Option<String>,
    pub decorators: Vec<Decorator>,
    pub members: Vec<Member<'a>>,
}

/// The end of a template literal whose backtick opens before `i`.
fn template(b: &[u8], mut i: usize) -> Option<usize> {
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'`' => return Some(i),
            b'$' if b.get(i + 1) == Some(&b'{') => {
                let mut depth = 1;
                i += 2;
                while i < b.len() && depth > 0 {
                    match b[i] {
                        b'{' => depth += 1,
                        b'}' => depth -= 1,
                        b'`' => i = template(b, i + 1)?,
                        _ => {}
                    }
                    i += 1;
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    None
}

impl<'a> Source<'a> {
    pub fn parse(text: &'a str) -> Self {
        let mut source = Self { t: tokens(text), ..Self::default() };
        source.match_brackets();
        source.read_imports();
        source
    }

    fn match_brackets(&mut self) {
        let mut stack: Vec<usize> = Vec::new();
        for i in 0..self.t.len() {
            if self.t[i].kind != Kind::Punct {
                continue;
            }
            let open = match self.t[i].text {
                "(" | "[" | "{" => {
                    stack.push(i);
                    continue;
                }
                ")" => "(",
                "]" => "[",
                "}" => "{",
                _ => continue,
            };
            if stack.last().is_some_and(|&top| self.t[top].text == open) {
                let top = stack.pop().unwrap();
                self.t[top].pair = i;
                self.t[i].pair = top;
            }
        }
    }

    fn read_imports(&mut self) {
        let mut i = 0;
        while i < self.t.len() {
            if self.t[i].word("import") && !self.punct(i + 1, "(") && !self.punct(i + 1, ".") {
                let end = (i + 1..(i + 400).min(self.t.len())).find(|&j| self.t[j].kind == Kind::Text || self.punct(j, ";"));
                if let Some(end) = end.filter(|&j| self.t[j].kind == Kind::Text) {
                    let module = self.t[end].text;
                    let from = end - usize::from(self.t[end - 1].word("from"));
                    self.clause(i + 1..from, module);
                    i = end;
                }
            } else if self.t[i].word("require") && self.punct(i + 1, "(") && self.punct(i + 3, ")") && self.punct(i.wrapping_sub(1), "=") {
                let module = self.t[i + 2].text;
                if self.t[i + 2].kind == Kind::Text {
                    // `require('x').y` is a member, not the module.
                    let member = if self.punct(i + 4, ".") { self.t.get(i + 5).map(|t| t.text) } else { None };
                    self.binding(i - 1, module, member.unwrap_or("*"));
                }
            }
            i += 1;
        }
        // `const { Schema } = mongoose` and `const Schema = mongoose.Schema`.
        for i in 1..self.t.len() {
            if !self.punct(i, "=") || self.t.get(i + 1).is_none_or(|t| !t.name()) {
                continue;
            }
            let Some(&(module, "*" | "default")) = self.imports.get(self.t[i + 1].text) else { continue };
            if self.punct(i + 2, ".") {
                if let Some(member) = self.t.get(i + 3).filter(|t| t.name() && !self.punct(i + 4, "(") && !self.punct(i + 4, ".")) {
                    self.binding(i, module, member.text);
                }
            } else if self.punct(i - 1, "}") {
                self.binding(i, module, "*");
            }
        }
    }

    /// `default, { a as b, type c }` or `* as ns` of an import.
    fn clause(&mut self, range: Range<usize>, module: &'a str) {
        for part in self.split(range) {
            let first = part.start;
            if self.punct(first, "{") {
                for item in self.split(first + 1..self.close(first)) {
                    let words: Vec<&'a str> =
                        self.t[item].iter().map(|t| t.text).filter(|w| *w != "as").collect();
                    let words = if words.len() > 1 && words[0] == "type" { &words[1..] } else { &words };
                    if let (Some(name), Some(local)) = (words.first(), words.last()) {
                        self.imports.insert(local, (module, name));
                    }
                }
            } else if let Some(last) = self.t[part].iter().rfind(|t| t.name()) {
                let name = if self.punct(first, "*") { "*" } else { "default" };
                self.imports.insert(last.text, (module, name));
            }
        }
    }

    /// The names declared before the `=` at `at`.
    fn binding(&mut self, at: usize, module: &'a str, name: &'a str) {
        if at == 0 {
            return;
        }
        if self.punct(at - 1, "}") {
            let open = self.t[at - 1].pair;
            for entry in self.entries(open) {
                if let Some(local) = self.t.get(entry.value.start) {
                    self.imports.insert(local.text, (module, entry.key));
                }
            }
        } else if self.t[at - 1].name() {
            self.imports.insert(self.t[at - 1].text, (module, name));
        }
    }

    pub fn punct(&self, i: usize, punct: &str) -> bool {
        self.t.get(i).is_some_and(|t| t.is(punct))
    }

    /// The bracket that closes the one at `open`, or the end of the file.
    pub fn close(&self, open: usize) -> usize {
        match self.t.get(open) {
            Some(t) if t.pair > open => t.pair,
            _ => self.t.len(),
        }
    }

    /// The closest pair of braces around a token.
    pub fn scope(&self, at: usize) -> Range<usize> {
        let mut i = at;
        while i > 0 {
            i -= 1;
            let pair = self.t[i].pair;
            if matches!(self.t[i].text, ")" | "]" | "}") && pair > 0 && pair < i {
                i = pair;
            } else if self.punct(i, "{") {
                return i..self.close(i);
            }
        }
        0..self.t.len()
    }

    /// Splits on commas outside brackets.
    pub fn split(&self, range: Range<usize>) -> Vec<Range<usize>> {
        let mut parts = Vec::new();
        let (mut i, mut start) = (range.start, range.start);
        while i < range.end {
            if self.t[i].pair > i {
                i = self.t[i].pair;
            } else if self.t[i].is(",") {
                parts.push(start..i);
                start = i + 1;
            }
            i += 1;
        }
        parts.push(start..range.end);
        parts.retain(|p| p.start < p.end);
        parts
    }

    /// The arguments of the call whose parenthesis opens at `open`.
    pub fn arguments(&self, open: usize) -> Vec<Range<usize>> {
        self.split(open + 1..self.close(open))
    }

    /// The properties of an object literal. A spread has the key `...`.
    pub fn entries(&self, open: usize) -> Vec<Entry<'a>> {
        if !self.punct(open, "{") {
            return Vec::new();
        }
        self.split(open + 1..self.close(open))
            .into_iter()
            .filter_map(|part| {
                let first = &self.t[part.start];
                let entry = |value| Some(Entry { key: first.text, line: first.line, value });
                if first.is("...") {
                    return entry(part.start + 1..part.end);
                }
                if !matches!(first.kind, Kind::Word | Kind::Text) {
                    return None;
                }
                if self.punct(part.start + 1, ":") {
                    entry(part.start + 2..part.end)
                } else {
                    (part.len() == 1).then(|| entry(part))?
                }
            })
            .collect()
    }

    pub fn entry(&self, range: &Range<usize>, key: &str) -> Option<Range<usize>> {
        self.entries(range.start).into_iter().find(|e| e.key == key).map(|e| e.value)
    }

    /// `a.b.c`, when the range is nothing else.
    pub fn path(&self, range: &Range<usize>) -> Option<String> {
        let t = self.t.get(range.clone()).filter(|t| t.len() % 2 == 1)?;
        t.iter()
            .enumerate()
            .all(|(i, t)| if i % 2 == 0 { t.name() } else { t.is(".") || t.is("?.") })
            .then(|| t.iter().step_by(2).map(|t| t.text).collect::<Vec<_>>().join("."))
    }

    /// A string without interpolations.
    pub fn string(&self, range: &Range<usize>) -> Option<&'a str> {
        match self.t.get(range.clone())? {
            [t] if t.kind == Kind::Text || (t.kind == Kind::Template && !t.text.contains("${")) => Some(t.text),
            _ => None,
        }
    }

    pub fn is_true(&self, range: &Range<usize>) -> bool {
        self.t[range.clone()].first().is_some_and(|t| t.word("true"))
    }

    /// The name a thunk or a plain reference points at: `() => User`, `User`,
    /// `'User'` or `User.name`.
    pub fn target(&self, range: &Range<usize>) -> Option<String> {
        if let Some(name) = self.string(range) {
            return Some(name.to_string());
        }
        let start = range.clone().rfind(|&i| self.punct(i, "=>")).map_or(range.start, |i| i + 1);
        let mut body = start..range.end;
        // Circular imports are often wrapped: `forwardRef(() => User)`.
        if self.t.get(start).is_some_and(|t| t.word("forwardRef")) {
            body = start + 2..range.end - 1;
        }
        let path = self.path(&body)?;
        Some(path.strip_suffix(".name").unwrap_or(&path).rsplit('.').next()?.to_string())
    }

    /// The module and export a local name or `namespace.name` comes from.
    pub fn origin(&self, path: &str) -> Option<(&'a str, String)> {
        let (head, rest) = path.split_once('.').unwrap_or((path, ""));
        let &(module, name) = self.imports.get(head)?;
        Some((module, match (name, rest) {
            ("*" | "default", rest) if !rest.is_empty() => rest.to_string(),
            (name, "") => name.to_string(),
            (name, rest) => format!("{name}.{rest}"),
        }))
    }

    /// A type annotation as written, on one line.
    pub fn text(&self, range: Range<usize>) -> String {
        let mut out = String::new();
        for token in self.t.get(range).unwrap_or_default() {
            let separate = matches!(token.text, "|" | "&" | "=>") && token.kind == Kind::Punct;
            let after = out.ends_with(['|', '&', ',', ';', ':']) || out.ends_with("=>");
            let words = out.ends_with(|c: char| c.is_alphanumeric()) && token.kind == Kind::Word;
            if !out.is_empty() && (separate || after || words) {
                out.push(' ');
            }
            if token.kind == Kind::Text {
                out.extend(["'", token.text, "'"]);
            } else {
                out.push_str(token.text);
            }
        }
        out
    }

    /// Where the type starting at `i` ends. Semicolons are optional.
    fn type_end(&self, start: usize, end: usize) -> usize {
        let (mut i, mut angle) = (start, 0);
        while i < end {
            let t = &self.t[i];
            if angle == 0 && i > start {
                let previous = &self.t[i - 1];
                let open = previous.kind == Kind::Punct && matches!(previous.text, "|" | "&" | "=>" | ":" | "<" | ",");
                let continues = t.kind == Kind::Punct && matches!(t.text, "|" | "&" | "=>");
                if t.kind == Kind::Punct && matches!(t.text, ";" | "=" | "," | ")")
                    || t.is("{") && !open
                    || t.line > previous.line && !open && !continues
                {
                    return i;
                }
            }
            match t.text {
                "<" if t.kind == Kind::Punct => angle += 1,
                ">" if t.kind == Kind::Punct => angle -= 1,
                _ => {}
            }
            i = if t.pair > i { t.pair + 1 } else { i + 1 };
        }
        end
    }

    fn value_end(&self, start: usize, end: usize) -> usize {
        let mut i = start;
        while i < end {
            let t = &self.t[i];
            if t.is(";") {
                return i;
            }
            if i > start {
                let previous = &self.t[i - 1];
                let finished = previous.kind != Kind::Punct || matches!(previous.text, ")" | "]" | "}");
                if finished && t.line > previous.line && (t.kind == Kind::Word || t.is("@")) {
                    return i;
                }
            }
            i = if t.pair > i { t.pair + 1 } else { i + 1 };
        }
        end
    }

    fn decorator(&self, at: usize) -> (Decorator, usize) {
        let mut i = at + 1;
        let mut path = String::new();
        while let Some(t) = self.t.get(i).filter(|t| t.name()) {
            path.push_str(t.text);
            i += 1;
            if !self.punct(i, ".") {
                break;
            }
            path.push('.');
            i += 1;
        }
        let open = self.punct(i, "(").then_some(i);
        (Decorator { path, open }, open.map_or(i, |open| self.close(open) + 1))
    }

    pub fn classes(&self) -> Vec<Class<'a>> {
        let mut classes = Vec::new();
        let mut decorators = Vec::new();
        let mut i = 0;
        while i < self.t.len() {
            let t = &self.t[i];
            if t.is("@") {
                let (decorator, next) = self.decorator(i);
                decorators.push(decorator);
                i = next;
                continue;
            }
            if t.word("class")
                && let Some(name) = self.t.get(i + 1).filter(|t| t.name())
                && let Some(open) = self.body(i + 2)
            {
                let base = (i + 2..open).find(|&j| self.t[j].word("extends")).and_then(|j| {
                    let end = (j + 1..open).find(|&k| self.t[k].kind == Kind::Word && k > j + 1 && !self.punct(k - 1, ".") || self.punct(k, "<") || self.punct(k, "("));
                    self.path(&(j + 1..end.unwrap_or(open)))
                });
                classes.push(Class {
                    name: name.text,
                    line: t.line,
                    base,
                    decorators: std::mem::take(&mut decorators),
                    members: self.members(open),
                });
                i = self.close(open);
            } else if !(t.kind == Kind::Word && matches!(t.text, "export" | "default" | "abstract" | "declare")) {
                decorators.clear();
            }
            i += 1;
        }
        classes
    }

    /// The brace that opens a class body, after its heritage clause.
    fn body(&self, from: usize) -> Option<usize> {
        let mut i = from;
        while i < self.t.len().min(from + 200) {
            if self.punct(i, "{") {
                // `implements Base<{ a: string }>` is not the body.
                if !self.punct(i - 1, "<") && !self.punct(i - 1, ",") {
                    return Some(i);
                }
                i = self.close(i);
            } else if self.punct(i, ";") {
                return None;
            }
            i += 1;
        }
        None
    }

    fn members(&self, open: usize) -> Vec<Member<'a>> {
        const MODIFIERS: &[&str] = &[
            "public", "private", "protected", "readonly", "static", "declare", "override", "abstract", "accessor", "async", "get", "set",
        ];
        let end = self.close(open);
        let mut members = Vec::new();
        let mut decorators = Vec::new();
        let mut i = open + 1;
        while i < end {
            let t = &self.t[i];
            if t.is("@") {
                let (decorator, next) = self.decorator(i);
                decorators.push(decorator);
                i = next;
                continue;
            }
            if !matches!(t.kind, Kind::Word | Kind::Text) {
                i = if t.pair > i { t.pair + 1 } else { i + 1 };
                decorators.clear();
                continue;
            }
            let next = self.t.get(i + 1);
            if MODIFIERS.contains(&t.text) && next.is_some_and(|n| n.kind != Kind::Punct || matches!(n.text, "[" | "@" | "*")) {
                i += 1;
                continue;
            }
            let mut member =
                Member { name: t.text, line: t.line, optional: false, ty: String::new(), decorators: std::mem::take(&mut decorators) };
            i += 1;
            if self.punct(i, "?") || self.punct(i, "!") {
                member.optional = self.punct(i, "?");
                i += 1;
            }
            if self.punct(i, "(") || self.punct(i, "<") {
                while i < end && !self.punct(i, "(") {
                    i += 1;
                }
                i = self.close(i) + 1;
                if self.punct(i, ":") {
                    i = self.type_end(i + 1, end);
                }
                if self.punct(i, "{") {
                    i = self.close(i) + 1;
                }
                continue;
            }
            if self.punct(i, ":") {
                let stop = self.type_end(i + 1, end);
                member.ty = self.text(i + 1..stop);
                i = stop;
            }
            if self.punct(i, "=") {
                i = self.value_end(i + 1, end);
            }
            members.push(member);
        }
        members
    }

    /// The values of `enum Name { … }`.
    pub fn enumeration(&self, name: &str) -> Option<Vec<String>> {
        let at = (0..self.t.len()).find(|&i| {
            self.t[i].word("enum") && self.t.get(i + 1).is_some_and(|t| t.word(name)) && self.punct(i + 2, "{")
        })?;
        Some(
            self.split(at + 3..self.close(at + 2))
                .into_iter()
                .filter_map(|part| {
                    let value = if self.punct(part.start + 1, "=") { self.string(&(part.start + 2..part.end)) } else { None };
                    Some(value.unwrap_or(self.t.get(part.start)?.text).to_string())
                })
                .collect(),
        )
    }
}

fn tokens(text: &str) -> Vec<Token<'_>> {
    let b = text.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'$' | b'#') || c >= 128;
    let mut tokens: Vec<Token> = Vec::new();
    let (mut i, mut line) = (0, 1);
    while i < b.len() {
        let (start, c) = (i, b[i]);
        i += 1;
        if c.is_ascii_whitespace() {
            line += usize::from(c == b'\n');
            continue;
        }
        let regex = c == b'/' && regex_allowed(tokens.last());
        let mut push = |from: usize, to: usize, kind| tokens.push(Token { text: &text[from..to], kind, line, pair: 0 });
        let rest_of_line = || b[start + 1..].iter().position(|&c| c == b'\n').map_or(b.len(), |n| start + 1 + n);
        if c == b'/' && b.get(i) == Some(&b'/') {
            i = rest_of_line();
        } else if c == b'/' && b.get(i) == Some(&b'*') {
            i = text[i + 1..].find("*/").map_or(b.len(), |n| i + n + 3);
        } else if word(c) {
            while i < b.len() && word(b[i]) {
                i += 1;
            }
            push(start, i, Kind::Word);
        } else if matches!(c, b'\'' | b'"') {
            let end = rest_of_line();
            let mut j = i;
            while j < end && b[j] != c {
                j += if b[j] == b'\\' { 2 } else { 1 };
            }
            // An apostrophe in JSX text opens nothing.
            if j < end {
                push(i, j, Kind::Text);
                i = j + 1;
            }
        } else if c == b'`' {
            let Some(end) = template(b, i) else { break };
            push(i, end, Kind::Template);
            i = end + 1;
        } else if regex {
            let end = rest_of_line();
            let (mut j, mut class) = (i, false);
            while j < end && (class || b[j] != b'/') {
                match b[j] {
                    b'\\' => j += 1,
                    b'[' => class = true,
                    b']' => class = false,
                    _ => {}
                }
                j += 1;
            }
            if j < end {
                i = j + 1;
            }
        } else {
            i = match &b[start..] {
                [b'.', b'.', b'.', ..] => start + 3,
                [b'=', b'>', ..] | [b'?', b'.', b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'$' | b'[' | b'(', ..] => start + 2,
                _ => i,
            };
            push(start, i, Kind::Punct);
        }
        line += b[start..i.min(b.len())].iter().filter(|&&c| c == b'\n').count();
    }
    tokens
}

fn regex_allowed(previous: Option<&Token>) -> bool {
    previous.is_none_or(|t| match t.kind {
        Kind::Punct => !matches!(t.text, ")" | "]" | "}" | "<" | "."),
        Kind::Word => matches!(t.text, "return" | "typeof" | "case" | "in" | "of"),
        _ => false,
    })
}

/// The code files of a project, read on first use.
pub(super) struct Scripts<'a> {
    pub project: &'a Project,
    files: BTreeMap<&'a str, (&'a str, OnceCell<Source<'a>>)>,
}

impl<'a> Scripts<'a> {
    pub fn new(project: &'a Project) -> Self {
        let files = project
            .code_files()
            .filter(|(file, _)| project.roles.get(*file) != Some(&super::classify::Role::Test))
            .map(|(file, text)| (file.as_str(), (text.as_str(), OnceCell::new())))
            .collect();
        Self { project, files }
    }

    pub fn get(&self, file: &str) -> Option<&Source<'a>> {
        self.files.get(file).map(|(text, source)| source.get_or_init(|| Source::parse(text)))
    }

    /// Files that mention one of the words, as a cheap filter before parsing.
    pub fn mentioning(&self, words: &[&str]) -> impl Iterator<Item = (&'a str, &Source<'a>)> {
        self.files
            .iter()
            .filter(move |(_, (text, _))| words.iter().any(|word| text.contains(word)))
            .map(|(file, (text, source))| (*file, source.get_or_init(|| Source::parse(text))))
    }

    /// The project file an import of `name` leads to.
    pub fn imported(&self, file: &str, name: &str) -> Option<String> {
        let (module, _) = self.get(file)?.imports.get(name)?;
        self.project.resolve(file, module).or_else(|| {
            // `src/…` and `@/…` are the usual aliases for the source folder.
            let path = module.strip_prefix("@/").or_else(|| module.strip_prefix("~/")).unwrap_or(module);
            let owner = self.project.owner(file);
            let base = if owner.is_empty() { String::new() } else { format!("{owner}/") };
            ["", "src/"].iter().find_map(|dir| self.project.resolve("", &format!("./{base}{dir}{path}")))
        })
    }

    /// Picks the declaration of `name` among the files that have one: here,
    /// where it is imported from, or the closest.
    pub fn nearest<'f>(&self, file: &str, name: &str, candidates: &[&'f str]) -> Option<&'f str> {
        if let Some(own) = candidates.iter().find(|c| **c == file) {
            return Some(own);
        }
        if let Some(target) = self.imported(file, name)
            && let Some(found) = candidates.iter().find(|c| **c == target)
        {
            return Some(found);
        }
        nearest(file, candidates)
    }

    /// Values of an enum declared in this file or imported by it.
    pub fn enumeration(&self, file: &str, name: &str) -> Option<Vec<String>> {
        self.get(file)?.enumeration(name).or_else(|| {
            let target = self.imported(file, name)?;
            let source = self.get(&target)?;
            source.enumeration(name).or_else(|| {
                // One step through a barrel file.
                super::scan::import_specifiers(self.files.get(target.as_str())?.0)
                    .into_iter()
                    .filter_map(|module| self.project.resolve(&target, module))
                    .find_map(|file| self.get(&file)?.enumeration(name))
            })
        })
    }
}

/// The only candidate, or the one that shares the longest folder with `file`.
pub(super) fn nearest<'f>(file: &str, candidates: &[&'f str]) -> Option<&'f str> {
    let shared = |other: &str| file.split('/').zip(other.split('/')).take_while(|(a, b)| a == b).count();
    let best = candidates.iter().map(|c| shared(c)).max()?;
    let mut closest = candidates.iter().filter(|c| shared(c) == best);
    closest.next().filter(|_| closest.next().is_none()).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_imports_in_every_form() {
        let source = Source::parse(
            "import mongoose, { Schema as S, type Model } from 'mongoose';\nimport * as orm from \"typeorm\"\nconst { Pool: P } = require('pg');\nconst redis = require('redis');\nconst Types = mongoose.Types;\nconst { model } = mongoose;",
        );
        let origin = |path: &str| source.origin(path).unwrap();
        assert_eq!(origin("S"), ("mongoose", "Schema".into()));
        assert_eq!(origin("mongoose.Schema"), ("mongoose", "Schema".into()));
        assert_eq!(origin("orm.Column"), ("typeorm", "Column".into()));
        assert_eq!(origin("P"), ("pg", "Pool".into()));
        assert_eq!(origin("redis.createClient"), ("redis", "createClient".into()));
        assert_eq!(origin("Types.ObjectId"), ("mongoose", "Types.ObjectId".into()));
        assert_eq!(origin("model"), ("mongoose", "model".into()));
    }

    #[test]
    fn reads_classes_without_semicolons() {
        let source = Source::parse(
            r#"
// it's a comment
const pattern = /[/'"{]/g, half = a / b
@Entity({ name: 'users' })
export class User extends Base<string> implements Other {
  static readonly x = { a: 1 }
  @Column({ type: 'jsonb' })
  settings?: Record<string, { on: boolean }> | null
  @OneToMany(() => Post, (post) => post.user)
  posts: Post[];
  constructor(private readonly redis: Redis) { super() }
  get name(): Promise<{ a: string }> { return `x ${`}`}` }
  @Column() age!: number
}
"#,
        );
        let classes = source.classes();
        assert_eq!(classes.len(), 1);
        let user = &classes[0];
        assert_eq!((user.name, user.base.as_deref(), user.decorators[0].path.as_str()), ("User", Some("Base"), "Entity"));
        let members: Vec<_> = user.members.iter().map(|m| (m.name, m.ty.as_str(), m.decorators.len())).collect();
        assert_eq!(
            members,
            [("x", "", 0), ("settings", "Record<string, {on: boolean}> | null", 1), ("posts", "Post[]", 1), ("age", "number", 1)]
        );
        let arguments = source.arguments(user.members[2].decorators[0].open.unwrap());
        assert_eq!(source.target(&arguments[0]).as_deref(), Some("Post"));
    }

    #[test]
    fn survives_unbalanced_code() {
        for text in ["class A {", "`${", "@", "import {", "a => ({", "enum E {", "const {} = require('x')", "}}}", "= require('x')"] {
            let source = Source::parse(text);
            source.classes();
            source.enumeration("E");
            for i in 0..source.t.len() {
                source.entries(i);
                source.arguments(i);
                source.scope(i);
            }
        }
    }
}
