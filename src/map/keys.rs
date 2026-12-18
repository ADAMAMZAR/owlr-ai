//! Key patterns of Redis and Valkey. A key-value store has no schema: its
//! structure is in the keys that the code builds. Patterns keep the literal
//! text and name what varies, e.g. `session:{userId}`. Values are never read.

use super::{
    documents::Access,
    js::{Kind, Scripts, Source},
    model::Model,
    native::ident,
    python::{Unit, argument, attr, children, text},
    scan::Project,
};
use serde::{Deserialize, Serialize};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    ops::Range,
    rc::Rc,
};
use tree_sitter::Node;

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySpace {
    /// `Redis` or `Valkey`.
    pub store: String,
    /// Empty for keys that are only known when the code runs.
    pub pattern: String,
    pub file: String,
    pub line: usize,
    /// `string`, `hash`, `list`, `set`, `sorted set`, `stream`, `channel`…
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub kinds: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub ttl: BTreeSet<String>,
    /// Literal fields of a hash.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub fields: BTreeSet<String>,
    pub accesses: Vec<Access>,
}

#[derive(Debug, Clone, PartialEq)]
enum Part {
    Text(String),
    Name(String),
    Call(String, Vec<Expression>),
    Any,
}
type Expression = Vec<Part>;

#[derive(Debug, Clone)]
struct Definition {
    name: String,
    /// The object or class that holds it, as in `KEYS.session`.
    parent: Option<String>,
    parameters: Vec<String>,
    callable: bool,
    /// Where a variable is visible.
    scope: Range<usize>,
    at: usize,
    value: Expression,
    number: Option<u64>,
}

#[derive(Debug, Clone)]
struct Use {
    line: usize,
    at: usize,
    receiver: String,
    command: String,
    keys: Vec<Expression>,
    ttl: Option<Expression>,
    seconds: bool,
    fields: Vec<String>,
}

#[derive(Debug, Default)]
pub(super) struct Facts {
    definitions: Vec<Definition>,
    uses: Vec<Use>,
    clients: BTreeSet<String>,
    /// Variables filled by a function, which may return a client.
    created: Vec<(String, String)>,
    factories: BTreeSet<String>,
    valkey: bool,
}

/// The type of value a command works on, and whether it only reads.
fn command(name: &str) -> Option<(&'static str, bool)> {
    let kind = match name {
        "get" | "set" | "setex" | "psetex" | "setnx" | "getset" | "getdel" | "getex" | "incr" | "incrby" | "incrbyfloat" | "decr" | "decrby"
        | "append" | "strlen" | "mget" | "mset" | "msetnx" | "setbit" | "getbit" | "bitcount" | "setrange" | "getrange" => "string",
        "hget" | "hset" | "hmset" | "hmget" | "hgetall" | "hdel" | "hexists" | "hincrby" | "hincrbyfloat" | "hkeys" | "hvals" | "hlen"
        | "hscan" | "hsetnx" => "hash",
        "lpush" | "rpush" | "lpop" | "rpop" | "blpop" | "brpop" | "lrange" | "llen" | "ltrim" | "lrem" | "lindex" | "lset" | "lmove"
        | "rpoplpush" | "brpoplpush" | "lpushx" | "rpushx" => "list",
        "sadd" | "srem" | "smembers" | "sismember" | "smismember" | "scard" | "spop" | "srandmember" | "sscan" | "sunion" | "sinter"
        | "sdiff" => "set",
        "zadd" | "zrem" | "zrange" | "zrangebyscore" | "zrevrange" | "zrevrangebyscore" | "zrank" | "zrevrank" | "zscore" | "zcard"
        | "zcount" | "zincrby" | "zremrangebyscore" | "zremrangebyrank" | "zpopmin" | "zpopmax" | "zscan" => "sorted set",
        "xadd" | "xread" | "xreadgroup" | "xrange" | "xrevrange" | "xack" | "xgroup" | "xlen" | "xtrim" | "xdel" | "xpending" | "xautoclaim" => {
            "stream"
        }
        "publish" | "subscribe" | "psubscribe" | "unsubscribe" | "punsubscribe" => "channel",
        "pfadd" | "pfcount" => "HyperLogLog",
        "geoadd" | "geosearch" | "georadius" | "geopos" | "geodist" => "geo",
        "jsonget" | "jsonset" | "jsondel" => "JSON",
        "del" | "delete" | "unlink" | "expire" | "pexpire" | "expireat" | "exists" | "ttl" | "pttl" | "persist" | "keys" | "scan"
        | "scaniter" | "type" | "touch" => "",
        _ => return None,
    };
    let reads = [
        "get", "mget", "strlen", "getbit", "bitcount", "getrange", "hget", "hmget", "hgetall", "hexists", "hkeys", "hvals", "hlen", "hscan",
        "lrange", "llen", "lindex", "smembers", "sismember", "smismember", "scard", "srandmember", "sscan", "sunion", "sinter", "sdiff",
        "zrange", "zrangebyscore", "zrevrange", "zrevrangebyscore", "zrank", "zrevrank", "zscore", "zcard", "zcount", "zscan", "xread",
        "xreadgroup", "xrange", "xrevrange", "xlen", "xpending", "subscribe", "psubscribe", "pfcount", "geosearch", "georadius", "geopos",
        "geodist", "jsonget", "exists", "ttl", "pttl", "keys", "scan", "scaniter", "type",
    ];
    Some((kind, reads.contains(&name)))
}

fn last(path: &str) -> &str {
    path.rsplit('.').next().unwrap_or(path)
}

fn named(receiver: &str) -> bool {
    let name = receiver.to_ascii_lowercase();
    name.contains("redis") || name.contains("valkey")
}

// ---- JavaScript and TypeScript ----------------------------------------

fn template(raw: &str) -> Expression {
    let mut parts = Vec::new();
    let mut rest = raw;
    while let Some(start) = rest.find("${") {
        parts.push(Part::Text(rest[..start].to_string()));
        let mut depth = 1;
        let end = rest[start + 2..].char_indices().find(|(_, c)| {
            depth += match c {
                '{' => 1,
                '}' => -1,
                _ => 0,
            };
            depth == 0
        });
        let Some((end, _)) = end else { return vec![Part::Any] };
        let inner = Source::parse(&rest[start + 2..start + 2 + end]);
        let value = expression(&inner, 0..inner.t.len());
        // `${a ?? b}` varies. Its operands say nothing.
        parts.extend(if value.iter().any(|p| matches!(p, Part::Text(_))) && value.len() > 1 { vec![Part::Any] } else { value });
        rest = &rest[start + 3 + end..];
    }
    parts.push(Part::Text(rest.to_string()));
    parts
}

fn expression(source: &Source, mut range: Range<usize>) -> Expression {
    if range.len() >= 2 && source.t[range.end - 1].word("const") && source.t[range.end - 2].word("as") {
        range.end -= 2;
    }
    while range.start < range.end && (source.t[range.start].word("await") || source.punct(range.start, "...")) {
        range.start += 1;
    }
    let mut parts = Vec::new();
    let (mut i, mut start) = (range.start, range.start);
    while i <= range.end {
        if i == range.end || source.punct(i, "+") {
            parts.extend(operand(source, start..i));
            start = i + 1;
        } else if source.close(i) < range.end && source.close(i) > i {
            i = source.close(i);
        }
        i += 1;
    }
    parts
}

fn operand(source: &Source, range: Range<usize>) -> Expression {
    let Some(first) = source.t.get(range.start).filter(|_| !range.is_empty()) else { return vec![Part::Any] };
    if range.len() == 1 {
        match first.kind {
            Kind::Text => return vec![Part::Text(first.text.to_string())],
            Kind::Template => return template(first.text),
            _ => {}
        }
    }
    if let Some(path) = source.path(&range) {
        return vec![Part::Name(path)];
    }
    if first.is("(") && source.close(range.start) == range.end - 1 {
        return expression(source, range.start + 1..range.end - 1);
    }
    // `['user', id].join(':')`
    if first.is("[") {
        let close = source.close(range.start);
        let separator = source.string(&(close + 4..close + 5)).filter(|_| source.t.get(close + 2).is_some_and(|t| t.word("join")));
        if let Some(separator) = separator.filter(|_| close + 6 == range.end) {
            let mut parts = Vec::new();
            for (i, item) in source.arguments(range.start).into_iter().enumerate() {
                if i > 0 {
                    parts.push(Part::Text(separator.to_string()));
                }
                parts.extend(expression(source, item));
            }
            return parts;
        }
        return vec![Part::Any];
    }
    let Some(open) = range.clone().find(|&i| source.punct(i, "(")).filter(|&open| source.close(open) == range.end - 1) else {
        return vec![Part::Any];
    };
    let Some(path) = source.path(&(range.start..open)) else { return vec![Part::Any] };
    let mut arguments: Vec<Expression> = source.arguments(open).into_iter().map(|a| expression(source, a)).collect();
    if matches!(path.as_str(), "String" | "Number" | "encodeURIComponent") && arguments.len() == 1 {
        return arguments.remove(0);
    }
    if let Some((object, "toString" | "trim" | "toLowerCase" | "toUpperCase" | "toISOString" | "toHexString" | "toFixed")) = path.rsplit_once('.') {
        return vec![Part::Name(object.to_string())];
    }
    vec![Part::Call(path, arguments)]
}

/// `60 * 15`
fn product<'a>(tokens: impl Iterator<Item = &'a str>) -> Option<u64> {
    let mut total = None;
    for (i, token) in tokens.enumerate() {
        if i.is_multiple_of(2) {
            total = Some(total.unwrap_or(1u64).checked_mul(token.replace('_', "").parse().ok()?)?);
        } else if token != "*" {
            return None;
        }
    }
    total
}

/// The expression that starts at `start`.
fn value(source: &Source, start: usize) -> Range<usize> {
    let mut i = start;
    while i < source.t.len() {
        let token = &source.t[i];
        if token.kind == Kind::Punct && matches!(token.text, "," | ";" | ")" | "]" | "}") {
            break;
        }
        if i > start {
            let previous = &source.t[i - 1];
            let finished = previous.kind != Kind::Punct || matches!(previous.text, ")" | "]" | "}");
            if finished && token.line > previous.line && token.kind == Kind::Word {
                break;
            }
        }
        let close = source.close(i);
        i = if close < source.t.len() && close > i { close + 1 } else { i + 1 };
    }
    start..i
}

fn parameters(source: &Source, open: usize) -> Vec<String> {
    source.arguments(open).into_iter().filter_map(|a| source.t.get(a.start)).map(|t| t.text.to_string()).collect()
}

/// The only `return` of a function body.
fn returned(source: &Source, open: usize) -> Option<Range<usize>> {
    let mut found = (open + 1..source.close(open)).filter(|&i| source.t[i].word("return") && source.scope(i).start == open);
    let only = found.next().filter(|_| found.next().is_none())?;
    Some(value(source, only + 1))
}

/// Where the body of an arrow function starts, if `at` starts one.
fn arrow(source: &Source, mut at: usize) -> Option<(Vec<String>, usize)> {
    if source.t.get(at)?.word("async") {
        at += 1;
    }
    if source.punct(at, "(") {
        let mut end = source.close(at) + 1;
        if source.punct(end, ":") {
            end = (end..source.t.len().min(end + 40)).find(|&i| source.punct(i, "=>"))?;
        }
        return source.punct(end, "=>").then(|| (parameters(source, at), end + 1));
    }
    source.punct(at + 1, "=>").then(|| (vec![source.t[at].text.to_string()], at + 2))
}

fn variable(source: &Source, equals: usize) -> Option<String> {
    let before = equals.checked_sub(1)?;
    let start = (equals.saturating_sub(16)..equals).rfind(|&i| matches!(source.t[i].text, "const" | "let" | "var" | "readonly" | "static"));
    if let Some(name) = start.and_then(|i| source.t.get(i + 1)).filter(|t| ident(t.text) && t.text != "readonly") {
        return Some(name.text.to_string());
    }
    Some(source.t[before].text.to_string()).filter(|name| ident(name))
}

fn script(source: &Source) -> Facts {
    let store = |name: &str| {
        let (module, _) = source.imports.get(name)?;
        super::scan::package_name(module).and_then(|package| super::stores::npm(&package)).filter(|s| matches!(*s, "Redis" | "Valkey"))
    };
    let mut facts = Facts::default();
    let t = &source.t;
    for i in 0..t.len() {
        if source.punct(i, "=") || source.punct(i, ":") {
            let Some(next) = t.get(i + 1) else { continue };
            let property = source.punct(i, ":");
            let scope = source.scope(i);
            let parent = if property { scope.start.checked_sub(1).filter(|&e| source.punct(e, "=")).and_then(|e| variable(source, e)) } else { None };
            let name = if property {
                // `private readonly cache: Redis`
                if store(next.text).is_some() && i > 0 {
                    let name = if matches!(t[i - 1].text, "?" | "!") { i.saturating_sub(2) } else { i - 1 };
                    facts.clients.insert(t[name].text.to_string());
                }
                if parent.is_none() || i == 0 {
                    continue;
                }
                Some(t[i - 1].text.to_string())
            } else {
                variable(source, i)
            };
            let Some(name) = name else { continue };
            let range = value(source, i + 1);
            let start = range.start + usize::from(t.get(range.start).is_some_and(|t| t.word("await")));
            let created = t.get(start).is_some_and(|t| t.word("new"));
            if let Some(factory) = t.get(start + usize::from(created)).filter(|_| range.len() > 1) {
                if let Some(found) = store(factory.text) {
                    facts.clients.insert(name.clone());
                    facts.valkey |= found == "Valkey";
                    continue;
                }
                // `const pipe = redis.pipeline()`
                let chain: Vec<&str> = t[range.clone()].iter().map(|t| t.text).collect();
                if matches!(chain.as_slice(), [.., "." | "?.", "multi" | "pipeline" | "duplicate", "(", ")"]) {
                    facts.created.push((name.clone(), chain[..chain.len() - 4].last().unwrap_or(&"").to_string()));
                }
            }
            let mut definition = Definition {
                name,
                parent,
                parameters: Vec::new(),
                callable: false,
                scope,
                at: i,
                value: Vec::new(),
                number: product(t[range.clone()].iter().filter(|t| !t.word("as") && !t.word("const")).map(|t| t.text)),
            };
            if let Some((parameters, body)) = arrow(source, i + 1) {
                let body = if source.punct(body, "{") { returned(source, body) } else { Some(value(source, body)) };
                let Some(body) = body else { continue };
                definition = Definition { parameters, callable: true, value: expression(source, body), ..definition };
            } else {
                definition.value = expression(source, range);
            }
            facts.definitions.push(definition);
        } else if source.punct(i, "(") && i > 0 && t[i - 1].kind == Kind::Word {
            let name = t[i - 1].text;
            let mut body = source.close(i) + 1;
            if source.punct(body, ":") {
                body = (body..t.len().min(body + 30)).find(|&j| source.punct(j, "{")).unwrap_or(body);
            }
            if source.punct(body, "{") && !matches!(name, "if" | "for" | "while" | "switch" | "catch" | "function") {
                if let Some(range) = returned(source, body) {
                    facts.definitions.push(Definition {
                        name: name.to_string(),
                        parent: None,
                        parameters: parameters(source, i),
                        callable: true,
                        scope: 0..t.len(),
                        at: i,
                        value: expression(source, range),
                        number: None,
                    });
                }
                continue;
            }
            facts.uses.extend(script_use(source, i));
        }
    }
    facts
}

fn script_use(source: &Source, open: usize) -> Option<Use> {
    let t = &source.t;
    let at = open - 1;
    let dot = |i: usize| source.punct(i, ".") || source.punct(i, "?.");
    if at < 2 || !dot(at - 1) {
        return None;
    }
    // `redis.multi().set(…).expire(…)`
    let mut owner = at - 2;
    while source.punct(owner, ")") {
        let opened = (0..owner).rfind(|&i| source.punct(i, "(") && source.close(i) == owner)?;
        owner = opened.checked_sub(3).filter(|_| dot(opened - 2))?;
    }
    let mut name = t[at].text.to_ascii_lowercase();
    let mut receiver = t.get(owner)?.text;
    if receiver.eq_ignore_ascii_case("json") && owner > 1 && dot(owner - 1) {
        name = format!("json{name}");
        receiver = t[owner - 2].text;
    }
    let arguments = source.arguments(open);
    let first = arguments.first()?;
    let matched = || arguments.iter().position(|a| source.string(a).is_some_and(|s| s.eq_ignore_ascii_case("match"))).and_then(|i| arguments.get(i + 1));
    let keys = if name.starts_with("scan") {
        // `scan(cursor, 'MATCH', pattern)`
        let options = || arguments.iter().find_map(|a| source.entry(a, "match").or_else(|| source.entry(a, "MATCH")));
        matched().cloned().or_else(options).into_iter().map(|a| expression(source, a)).collect()
    } else if matches!(name.as_str(), "del" | "unlink" | "exists" | "mget" | "delete" | "touch") {
        arguments
            .iter()
            .flat_map(|a| if source.punct(a.start, "[") && source.close(a.start) == a.end - 1 { source.arguments(a.start) } else { vec![a.clone()] })
            .map(|a| expression(source, a))
            .collect()
    } else {
        vec![expression(source, first.clone())]
    };
    // `{ EX: 60 }` or `'EX', 60`
    let option = |key: &str| {
        arguments.iter().skip(2).find_map(|a| source.entry(a, key)).or_else(|| {
            let i = arguments.iter().position(|a| source.string(a).is_some_and(|s| s.eq_ignore_ascii_case(key)))?;
            arguments.get(i + 1).cloned()
        })
    };
    let (ttl, seconds) = match name.as_str() {
        "setex" | "expire" => (arguments.get(1).cloned(), true),
        "psetex" | "pexpire" => (arguments.get(1).cloned(), false),
        "set" => option("EX").map_or_else(|| (option("PX"), false), |range| (Some(range), true)),
        _ => (None, true),
    };
    let ttl = ttl.map(|range| match product(t[range.clone()].iter().map(|t| t.text)) {
        Some(number) => vec![Part::Text(number.to_string())],
        None => expression(source, range),
    });
    let mut fields = Vec::new();
    if matches!(name.as_str(), "hset" | "hget" | "hdel" | "hincrby" | "hexists" | "hmset" | "hmget" | "hsetnx") {
        let body = arguments.get(1)?;
        fields.extend(source.string(body).map(str::to_string));
        fields.extend(source.entries(body.start).iter().filter(|e| e.key != "...").map(|e| e.key.to_string()));
    }
    Some(Use { line: t[at].line, at, receiver: receiver.to_string(), command: name, keys, ttl, seconds, fields })
}

// ---- Python -----------------------------------------------------------

fn python_expression(s: &str, n: Node) -> Expression {
    match n.kind() {
        "await" | "parenthesized_expression" => n.named_child(0).map_or_else(|| vec![Part::Any], |n| python_expression(s, n)),
        "concatenated_string" => children(n).flat_map(|n| python_expression(s, n)).collect(),
        "string" => {
            let mut parts = Vec::new();
            for child in children(n) {
                match child.kind() {
                    "string_content" => parts.push(Part::Text(text(s, child).replace("{{", "{").replace("}}", "}"))),
                    "interpolation" => {
                        let inner = child.child_by_field_name("expression").or_else(|| child.named_child(0));
                        parts.extend(inner.map_or_else(|| vec![Part::Any], |n| python_expression(s, n)));
                    }
                    _ => {}
                }
            }
            parts
        }
        "identifier" | "attribute" => {
            let path = text(s, n);
            vec![if path.split('.').all(ident) { Part::Name(path.to_string()) } else { Part::Any }]
        }
        // `claims["sub"]`
        "subscript" => {
            let key = n.child_by_field_name("subscript").filter(|k| k.kind() == "string").and_then(|k| super::native::quoted(text(s, k)));
            vec![key.filter(|k| ident(k)).map_or(Part::Any, |k| Part::Name(k.to_string()))]
        }
        "binary_operator" => {
            let (Some(left), Some(right)) = (n.child_by_field_name("left"), n.child_by_field_name("right")) else { return vec![Part::Any] };
            match attr(s, n, "operator") {
                Some("+") => [python_expression(s, left), python_expression(s, right)].concat(),
                Some("%") if left.kind() == "string" => holes(python_expression(s, left), &["%s", "%d"]),
                _ => vec![Part::Any],
            }
        }
        "call" => {
            let Some(function) = n.child_by_field_name("function") else { return vec![Part::Any] };
            if function.kind() == "attribute"
                && let (Some(object), Some("format")) = (function.child_by_field_name("object"), attr(s, function, "attribute"))
                && object.kind() == "string"
            {
                return holes(python_expression(s, object), &["{}", "{0}", "{1}", "{2}"]);
            }
            let path = text(s, function);
            if !path.split('.').all(ident) {
                return vec![Part::Any];
            }
            let arguments: Vec<Node> =
                n.child_by_field_name("arguments").into_iter().flat_map(children).filter(|n| n.kind() != "keyword_argument").collect();
            if path == "str"
                && let [only] = arguments.as_slice()
            {
                return python_expression(s, *only);
            }
            if let Some((object, "lower" | "upper" | "strip" | "hex")) = path.rsplit_once('.') {
                return vec![Part::Name(object.to_string())];
            }
            vec![Part::Call(path.to_string(), arguments.into_iter().map(|a| python_expression(s, a)).collect())]
        }
        _ => vec![Part::Any],
    }
}

/// Replaces the placeholders of a format string.
fn holes(parts: Expression, marks: &[&str]) -> Expression {
    let mut out = Vec::new();
    for part in parts {
        let Part::Text(mut rest) = part else {
            out.push(part);
            continue;
        };
        while let Some((at, mark)) = marks.iter().filter_map(|m| rest.find(m).map(|at| (at, *m))).min() {
            out.extend([Part::Text(rest[..at].to_string()), Part::Any]);
            rest = rest[at + mark.len()..].to_string();
        }
        out.push(Part::Text(rest));
    }
    out
}

struct Python<'a> {
    s: &'a str,
    unit: &'a Unit,
    facts: Facts,
}

impl Python<'_> {
    fn assign(&mut self, name: &str, value: Node, parent: Option<&str>, scope: &Range<usize>) {
        let value = if value.kind() == "await" { value.named_child(0).unwrap_or(value) } else { value };
        if value.kind() == "call"
            && let Some(function) = attr(self.s, value, "function")
        {
            if matches!(super::stores::constructor(self.unit, function), Some("Redis" | "Valkey")) {
                self.facts.clients.insert(name.to_string());
                return;
            }
            let pipe = function.rsplit_once('.').filter(|(_, m)| matches!(*m, "pipeline" | "pubsub" | "client")).map(|(object, _)| last(object));
            self.facts.created.push((name.to_string(), pipe.unwrap_or(function).to_string()));
        }
        let tokens: Vec<&str> = text(self.s, value).split_whitespace().collect();
        self.facts.definitions.push(Definition {
            name: name.to_string(),
            parent: parent.map(str::to_string),
            parameters: Vec::new(),
            callable: false,
            scope: scope.clone(),
            at: value.start_byte(),
            number: product(tokens.into_iter()),
            value: python_expression(self.s, value),
        });
    }

    fn visit(&mut self, n: Node, parent: Option<&str>, scope: &Range<usize>, deep: bool) {
        match n.kind() {
            "class_definition" => {
                let name = attr(self.s, n, "name").map(str::to_string);
                for child in children(n) {
                    self.visit(child, name.as_deref(), &n.byte_range(), deep);
                }
                return;
            }
            "function_definition" => {
                self.function(n);
                if deep {
                    let body = n.byte_range();
                    n.child_by_field_name("body").into_iter().flat_map(children).for_each(|c| self.visit(c, None, &body, deep));
                }
                return;
            }
            "assignment" => {
                let target = n.child_by_field_name("left").filter(|l| matches!(l.kind(), "identifier" | "attribute"));
                if let (Some(target), Some(value)) = (target, n.child_by_field_name("right")) {
                    self.assign(last(text(self.s, target)), value, parent, scope);
                }
            }
            "with_item" | "as_pattern" => {
                if let (Some(value), Some(alias)) = (n.named_child(0), n.child_by_field_name("alias")) {
                    self.assign(text(self.s, alias), value, None, scope);
                }
            }
            "call" if deep => self.call(n),
            _ => {}
        }
        if deep || matches!(n.kind(), "module" | "block" | "expression_statement" | "decorated_definition") {
            for child in children(n) {
                self.visit(child, parent, scope, deep);
            }
        }
    }

    fn function(&mut self, n: Node) {
        let Some(name) = attr(self.s, n, "name") else { return };
        let (mut results, mut client) = (Vec::new(), false);
        let mut stack: Vec<Node> = n.child_by_field_name("body").into_iter().collect();
        while let Some(n) = stack.pop() {
            if matches!(n.kind(), "function_definition" | "class_definition") {
                continue;
            }
            if n.kind() == "return_statement" {
                results.extend(n.named_child(0));
            }
            client |= n.kind() == "call"
                && attr(self.s, n, "function").is_some_and(|f| matches!(super::stores::constructor(self.unit, f), Some("Redis" | "Valkey")));
            stack.extend(children(n));
        }
        if client {
            self.facts.factories.insert(name.to_string());
        }
        let [only] = results.as_slice() else { return };
        let parameters = n
            .child_by_field_name("parameters")
            .into_iter()
            .flat_map(children)
            .filter_map(|p| attr(self.s, p, "name").or_else(|| p.named_child(0).map(|n| text(self.s, n))).or(Some(text(self.s, p))))
            .filter(|p| !matches!(*p, "self" | "cls"))
            .map(str::to_string)
            .collect();
        let value = python_expression(self.s, *only);
        self.facts.definitions.push(Definition {
            name: name.to_string(),
            parent: None,
            parameters,
            callable: true,
            scope: 0..usize::MAX,
            at: only.start_byte(),
            value,
            number: None,
        });
    }

    fn call(&mut self, n: Node) {
        let s = self.s;
        let Some(function) = n.child_by_field_name("function").filter(|f| f.kind() == "attribute") else { return };
        let (Some(mut object), Some(method)) = (function.child_by_field_name("object"), attr(s, function, "attribute")) else { return };
        let mut name = method.replace('_', "").to_ascii_lowercase();
        // `redis.pipeline().set(…)` and `redis.json().set(…)`
        while object.kind() == "call" {
            let Some(inner) = object.child_by_field_name("function").filter(|f| f.kind() == "attribute") else { return };
            if attr(s, inner, "attribute") == Some("json") {
                name = format!("json{name}");
            }
            let Some(next) = inner.child_by_field_name("object") else { return };
            object = next;
        }
        let arguments: Vec<Node> =
            n.child_by_field_name("arguments").into_iter().flat_map(children).filter(|n| n.kind() != "keyword_argument").collect();
        let pattern = argument(s, n, "match");
        let Some(first) = (if name.starts_with("scan") { pattern } else { arguments.first().copied() }) else { return };
        if !matches!(object.kind(), "identifier" | "attribute") {
            return;
        }
        let keys = match first.kind() {
            "list" | "tuple" if name == "mget" => children(first).map(|n| python_expression(s, n)).collect(),
            _ if matches!(name.as_str(), "delete" | "unlink" | "exists" | "mget") => arguments.iter().map(|n| python_expression(s, *n)).collect(),
            // `xread({"events": "$"})`
            "dictionary" => children(first).filter_map(|p| p.child_by_field_name("key")).map(|n| python_expression(s, n)).collect(),
            _ => vec![python_expression(s, first)],
        };
        let mut seconds = !name.starts_with('p');
        let ttl = match name.as_str() {
            "setex" | "expire" | "psetex" | "pexpire" => arguments.get(1).copied(),
            "set" => argument(s, n, "ex").or_else(|| {
                seconds = false;
                argument(s, n, "px")
            }),
            _ => None,
        };
        let mut fields = Vec::new();
        if name.starts_with('h') {
            let mapping = argument(s, n, "mapping").into_iter().flat_map(children).filter_map(|p| p.child_by_field_name("key"));
            fields.extend(arguments.get(1).copied().into_iter().chain(mapping).filter_map(|n| super::native::quoted(text(s, n))).map(str::to_string));
        }
        self.facts.uses.push(Use {
            line: n.start_position().row + 1,
            at: n.start_byte(),
            receiver: last(text(s, object)).to_string(),
            command: name,
            keys,
            ttl: ttl.map(|n| match product(text(s, n).split_whitespace()) {
                Some(number) => vec![Part::Text(number.to_string())],
                None => python_expression(s, n),
            }),
            seconds,
            fields,
        });
    }
}

/// Called while the syntax tree is there. Files without a client keep what
/// other files can use to build a key.
pub(super) fn python(unit: &Unit, s: &str, root: Node) -> Facts {
    let any = |words: &[&str]| words.iter().any(|w| s.contains(w));
    // A client can come from another file, under its usual name.
    let deep = any(&["redis", "Redis", "valkey", "Valkey"]) || any(&["client.", "cache.", "conn."]) && any(&[".set(", ".get(", ".delete("]);
    let facts = Facts { valkey: s.contains("valkey"), ..Facts::default() };
    let mut reader = Python { s, unit, facts };
    reader.visit(root, None, &(0..usize::MAX), deep);
    reader.facts
}

// ---- Resolution -------------------------------------------------------

struct Resolver<'a, 'p> {
    project: &'p Project,
    scripts: &'a Scripts<'p>,
    parsed: RefCell<BTreeMap<String, Rc<Facts>>>,
}

impl Resolver<'_, '_> {
    fn with<T>(&self, file: &str, f: impl FnOnce(&Facts) -> T) -> Option<T> {
        if let Some(unit) = self.project.python.get(file) {
            return Some(f(&unit.keys));
        }
        let known = self.parsed.borrow().get(file).cloned();
        let facts = match known {
            Some(facts) => facts,
            None => {
                let facts = Rc::new(script(self.scripts.get(file)?));
                self.parsed.borrow_mut().insert(file.to_string(), facts.clone());
                facts
            }
        };
        Some(f(&facts))
    }

    /// The declaration that `path` names, seen from `at` in `file`.
    fn find(&self, file: &str, path: &str, at: usize) -> Option<(String, Definition)> {
        let name = last(path);
        let own = !path.contains('.') || path.starts_with("this.") || path.starts_with("self.");
        let parent = path.rsplit_once('.').map(|(object, _)| last(object)).filter(|_| !own);
        let pick = |facts: &Facts, at: Option<usize>| {
            facts
                .definitions
                .iter()
                .filter(|d| d.name == name && if own { d.parent.is_none() || path.contains('.') } else { d.parent.is_none() || d.parent.as_deref() == parent })
                .filter(|d| d.callable || at.is_none_or(|at| d.scope.contains(&at) && d.at < at))
                .max_by_key(|d| (d.parent.as_deref() == parent, if at.is_some() { d.scope.start } else { usize::MAX - d.scope.start }, d.at))
                .cloned()
        };
        if let Some(found) = self.with(file, |facts| pick(facts, Some(at))).flatten() {
            return Some((file.to_string(), found));
        }
        let head = path.split('.').next()?;
        if let Some(unit) = self.project.python.get(file) {
            let target = unit.resolve(self.project, file, path).or_else(|| unit.resolve(self.project, file, head))?;
            let target = target.split('#').next()?.to_string();
            let found = self.with(&target, |facts| pick(facts, None)).flatten()?;
            return Some((target, found));
        }
        let mut targets: Vec<String> = self.scripts.imported(file, head).into_iter().collect();
        if matches!(head, "this") {
            // `this.keys.session(id)`: a class this file imports.
            let source = self.scripts.get(file)?;
            targets.extend(source.imports.keys().filter_map(|name| self.scripts.imported(file, name)));
        }
        targets.into_iter().find_map(|target| {
            let found = self.with(&target, |facts| pick(facts, None)).flatten()?;
            Some((target, found))
        })
    }

    fn text(&self, file: &str, value: &Expression, at: usize, bound: &BTreeMap<String, String>, depth: usize) -> String {
        let mut out = String::new();
        for part in value {
            match part {
                Part::Text(text) => out.push_str(text),
                Part::Any => out.push('*'),
                Part::Name(path) => {
                    let found = bound.get(path).cloned().or_else(|| {
                        let (file, definition) = self.find(file, path, at).filter(|(_, d)| depth < 5 && !d.callable)?;
                        Some(self.text(&file, &definition.value, definition.at, &BTreeMap::new(), depth + 1)).filter(|text| literal(text))
                    });
                    out.push_str(&found.unwrap_or_else(|| format!("{{{}}}", last(path))));
                }
                Part::Call(path, arguments) => {
                    let found = self.find(file, path, at).filter(|(_, d)| depth < 5 && d.callable).and_then(|(target, definition)| {
                        let bound = definition
                            .parameters
                            .iter()
                            .zip(arguments)
                            .filter_map(|(name, value)| {
                                let text = self.text(file, value, at, bound, depth + 1);
                                (!text.contains(['{', '*']) && !text.is_empty()).then(|| (name.clone(), text))
                            })
                            .collect();
                        Some(self.text(&target, &definition.value, definition.at, &bound, depth + 1)).filter(|text| literal(text))
                    });
                    out.push_str(&found.unwrap_or_else(|| format!("{{{}}}", last(path))));
                }
            }
        }
        out
    }

    fn duration(&self, file: &str, ttl: &Expression, at: usize, seconds: bool) -> Option<String> {
        let [part] = ttl.as_slice() else { return None };
        let number = match part {
            Part::Text(number) => number.parse().ok(),
            Part::Name(path) => self.find(file, path, at).and_then(|(_, d)| d.number),
            _ => None,
        };
        match (number, part) {
            (Some(number), _) => Some(humane(if seconds { number } else { number / 1000 })),
            (None, Part::Name(path)) => Some(last(path).to_string()),
            _ => None,
        }
    }
}

fn humane(seconds: u64) -> String {
    for (unit, size) in [("d", 86_400), ("h", 3_600), ("min", 60)] {
        if seconds >= size && seconds.is_multiple_of(size) {
            return format!("{} {unit}", seconds / size);
        }
    }
    format!("{seconds} s")
}

/// Whether a pattern says anything besides what varies.
fn literal(pattern: &str) -> bool {
    let mut inside = false;
    pattern.chars().any(|c| {
        match c {
            '{' => inside = true,
            '}' => inside = false,
            _ => return !inside && c.is_alphanumeric(),
        }
        false
    })
}

fn normalized(pattern: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for c in pattern.chars() {
        match c {
            '{' => inside = true,
            '}' => {
                inside = false;
                out.push('*');
            }
            _ if !inside => out.push(c),
            _ => {}
        }
    }
    out
}

pub(super) fn scan<'p>(project: &'p Project, scripts: &Scripts<'p>, model: &mut Model) {
    let stores: BTreeSet<&str> = model.stores.iter().map(|e| e.store()).filter(|s| matches!(*s, "Redis" | "Valkey")).collect();
    if stores.is_empty() {
        return;
    }
    let resolver = Resolver { project, scripts, parsed: RefCell::default() };
    let mut files: Vec<String> = scripts.mentioning(&["redis", "Redis", "valkey", "Valkey"]).map(|(file, _)| file.to_string()).collect();
    let test = |file: &str| project.roles.get(file) == Some(&super::classify::Role::Test);
    files.extend(project.python.iter().filter(|(file, unit)| !unit.keys.uses.is_empty() && !test(file)).map(|(file, _)| file.clone()));
    let mut found: BTreeMap<(String, String), KeySpace> = BTreeMap::new();
    for file in &files {
        let (uses, clients, created, valkey) =
            resolver.with(file, |f| (f.uses.clone(), f.clients.clone(), f.created.clone(), f.valkey)).unwrap_or_default();
        let mut clients = clients;
        for (name, function) in created {
            let direct = named(&function) || clients.contains(&function);
            let path = function.clone();
            let factory = || {
                let target = project.python.get(file)?.resolve(project, file, &path)?;
                let (target, name) = target.split_once('#')?;
                Some(project.python.get(target)?.keys.factories.contains(name))
            };
            if direct || factory().unwrap_or(false) {
                clients.insert(name);
            }
        }
        let store = match stores.iter().next() {
            Some(only) if stores.len() == 1 => only,
            _ if valkey => "Valkey",
            _ => "Redis",
        };
        for call in uses {
            let client = named(&call.receiver);
            let strong = client || clients.contains(&call.receiver);
            let known = command(&call.command);
            if !strong && (known.is_none() || !matches!(call.receiver.as_str(), "client" | "conn" | "connection" | "pipe" | "pipeline" | "cache" | "tx")) {
                continue;
            }
            for key in &call.keys {
                let pattern = resolver.text(file, key, call.at, &BTreeMap::new(), 0);
                let pattern = if pattern.len() > 160 { String::new() } else { pattern };
                let readable = literal(&pattern) && !pattern.starts_with('/') && !pattern.contains("://") && !pattern.contains(char::is_whitespace);
                // Anything that is not surely a client needs a key that looks like one.
                if readable && !(strong && known.is_some()) && (!pattern.contains(':') || pattern.contains('/')) || !readable && !(client && known.is_some()) {
                    continue;
                }
                let pattern = if readable { pattern } else { String::new() };
                let entry = found.entry((store.to_string(), normalized(&pattern))).or_default();
                // Names say more than `*`.
                if entry.store.is_empty() || entry.pattern.matches('*').count() > pattern.matches('*').count() {
                    entry.pattern = pattern;
                }
                if entry.store.is_empty() {
                    (entry.store, entry.file, entry.line) = (store.to_string(), file.clone(), call.line);
                }
                let (kind, reads) = known.unwrap_or(("", false));
                let mode = if known.is_none() { "call" } else if reads { "read" } else { "write" };
                entry.accesses.push(Access { file: file.clone(), line: call.line, operation: format!("{mode} · {}", call.command) });
                if entry.pattern.is_empty() {
                    continue;
                }
                entry.kinds.extend(Some(kind.to_string()).filter(|k| !k.is_empty()));
                entry.ttl.extend(call.ttl.as_ref().and_then(|ttl| resolver.duration(file, ttl, call.at, call.seconds)));
                entry.fields.extend(call.fields.iter().cloned());
            }
        }
    }
    model.key_spaces = found.into_values().collect();
    for space in &mut model.key_spaces {
        space.accesses.sort();
        space.accesses.dedup();
    }
}

#[cfg(test)]
mod tests {
    use super::super::{fixtures::model, model::Model};

    fn spaces(model: &Model) -> Vec<String> {
        let join = |set: &std::collections::BTreeSet<String>| set.iter().cloned().collect::<Vec<_>>().join("+");
        model
            .key_spaces
            .iter()
            .map(|k| format!("{} {} [{}] {} {} {}", k.store, k.pattern, join(&k.kinds), join(&k.ttl), join(&k.fields), k.accesses.len()))
            .collect()
    }

    #[test]
    fn reads_typescript_keys() {
        let model = model(&[
            ("package.json", r#"{"dependencies":{"ioredis":"5"}}"#),
            (
                "src/keys.ts",
                "export const KEYS = {\n  SESSION: (userId: string, device: string) =>\n    `session:${userId}:${device}` as const,\n  TAGS: 'all-tags' as const,\n} as const;\nexport const TTL = { SESSION: 7 * 24 * 60 * 60, // a week\n  TAGS: 90 };\n",
            ),
            (
                "src/auth.ts",
                r#"
import Redis from 'ioredis';
import { KEYS, TTL } from './keys.js';
const PREFIX = 'rate';
const WINDOW_SECONDS = 60 * 15;
export class Auth {
  constructor(private readonly cache: Redis, private readonly http: Http) {}
  private limitKey(ip: string): string { return `${PREFIX}:${ip.toString()}`; }
  async login(user: User, device: string) {
    const key = KEYS.SESSION(user.id, device);
    await this.cache.set(key, '1', 'EX', TTL.SESSION);
    await this.cache.get(key);
    await this.cache.multi().incr(this.limitKey(user.ip)).expire(this.limitKey(user.ip), WINDOW_SECONDS).exec();
    await this.cache.set(KEYS.TAGS, '[]', { EX: 60 * 5 });
    await this.cache.hset('profile:' + user.id, { name: user.name, secret: 'never-keep' });
    await this.cache.del(KEYS.SESSION(user.id, device), KEYS.TAGS);
    await this.http.get(`users:${user.id}`);
    new Map().get('not:a:key');
  }
  async otp(id: string) { await this.cache.set(`otp:${id}`, '1', 'EX', 900); }
  raw(key: string) { return this.redis.get(key); }
  list() { return this.redis.scan('0', 'MATCH', 'profile:*'); }
}
"#,
            ),
        ]);
        assert_eq!(
            spaces(&model),
            [
                "Redis  []   1",
                "Redis all-tags [string] 5 min  2",
                "Redis otp:{id} [string] 15 min  1",
                "Redis profile:{id} [hash]  name+secret 2",
                "Redis rate:{ip} [string] 15 min  2",
                "Redis session:{userId}:{device} [string] 7 d  3"
            ]
        );
        assert!(!serde_json::to_string(&model).unwrap().contains("never-keep"));
    }

    #[test]
    fn reads_python_keys() {
        let model = model(&[
            ("requirements.txt", "valkey>=6\n"),
            (
                "app/cache.py",
                r#"
import valkey.asyncio as valkey
CACHE_TOKEN = "token"
def connect():
    return valkey.from_url(settings.URL, password="never-keep")
def key(kind: str, value: str) -> str:
    digest = sha(value).hexdigest()
    return f"app:{settings.stage}:{kind}:{digest}"
"#,
            ),
            (
                "app/jobs.py",
                r#"
import httpx
from . import cache
TTL = 60 * 60
async def run(user, claims):
    async with cache.connect() as client:
        await client.set(cache.key("identity", f'{user.id}:{claims["sub"]}'), "x", ex=TTL)
        await client.get(cache.CACHE_TOKEN)
        await client.lpush("queue:{}".format(user.id), "a")
        async for found in client.scan_iter(match="app:*"):
            pass
async def fetch(url):
    async with httpx.AsyncClient() as http:
        return await http.get(url)
"#,
            ),
            (
                "app/routes.py",
                r#"
from .cache import key
async def pending(client, http, token):
    await http.get("users:1")
    await client.get("https://example.com/a:b")
    return await client.get(key("pending", token))
"#,
            ),
        ]);
        assert_eq!(
            spaces(&model),
            [
                "Valkey app:* []   1",
                "Valkey app:{stage}:identity:{digest} [string] 1 h  1",
                "Valkey app:{stage}:pending:{digest} [string]   1",
                "Valkey queue:* [list]   1",
                "Valkey token [string]   1"
            ]
        );
        assert!(!serde_json::to_string(&model).unwrap().contains("never-keep"));
    }
}
