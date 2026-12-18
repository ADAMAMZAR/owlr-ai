//! Small, bounded projection of YAML syntax, keeping source positions. No
//! alias expansion, merge evaluation, tagged construction or templating.
//! Anchor ids are kept so that a pipeline can follow its own templates.
use saphyr_parser::{Event, Parser, ScanError, Span};
use std::collections::BTreeMap;

/// Scalars longer than this are kept without their text.
pub(super) const TEXT: usize = 256;

#[derive(Default)]
pub(super) struct Node {
    pub line: usize,
    pub text: String,
    pub fields: BTreeMap<String, Node>,
    pub list: Vec<Node>,
    /// Zero when the node has no anchor, or is not an alias.
    pub anchor: usize,
    pub alias: usize,
}

impl Node {
    pub fn at(&self, path: &str) -> Option<&Self> {
        path.split('.')
            .try_fold(self, |node, key| node.fields.get(key))
    }
    pub fn get(&self, path: &str) -> &str {
        self.at(path).map_or("", |v| v.text.as_str())
    }
    pub fn items(&self, path: &str) -> &[Self] {
        self.at(path).map_or(&[], |v| v.list.as_slice())
    }
}

type Token<'a> = Result<(Event<'a>, Span), ScanError>;

fn decode<'a>(
    input: &mut impl Iterator<Item = Token<'a>>,
    (event, span): (Event<'a>, Span),
    limit: usize,
    depth: u8,
    strict: bool,
) -> Option<Node> {
    if depth > 48 {
        return None;
    }
    let mut node = Node {
        line: span.start.line(),
        ..Node::default()
    };
    match event {
        Event::Scalar(value, _, anchor, tag) => {
            node.anchor = anchor;
            if tag.is_none() && value.len() <= limit {
                node.text = value.into_owned();
            }
        }
        Event::Alias(id) => node.alias = id,
        Event::MappingStart(anchor, _) => {
            node.anchor = anchor;
            loop {
                let (entry, marker) = input.next()?.ok()?;
                if entry == Event::MappingEnd {
                    break;
                }
                let Event::Scalar(key, _, _, None) = entry else {
                    return None;
                };
                if key.len() > 256 || (strict && node.fields.contains_key(key.as_ref())) {
                    return None;
                }
                let first = input.next()?.ok()?;
                let mut child = decode(input, first, limit, depth + 1, strict)?;
                child.line = marker.start.line();
                node.fields.insert(key.into_owned(), child);
            }
        }
        Event::SequenceStart(anchor, _) => {
            node.anchor = anchor;
            loop {
                let entry = input.next()?.ok()?;
                if entry.0 == Event::SequenceEnd {
                    break;
                }
                node.list.push(decode(input, entry, limit, depth + 1, strict)?);
            }
        }
        _ => return None,
    }
    Some(node)
}

/// The documents before the first syntax error.
pub(super) fn documents(body: &str, limit: usize) -> Vec<Node> {
    read(body, limit, true)
}

/// Helm keeps the last of two equal keys, so its values can repeat one.
pub(super) fn values(body: &str) -> Vec<Node> {
    read(body, TEXT, false)
}

fn read(body: &str, limit: usize, strict: bool) -> Vec<Node> {
    let mut input = Parser::new_from_str(body).take(65536);
    let mut found = Vec::new();
    while let Some(Ok((event, _))) = input.next() {
        if !matches!(event, Event::DocumentStart(_)) {
            continue;
        }
        let Some(Ok(first)) = input.next() else { break };
        let Some(doc) = decode(&mut input, first, limit, 0, strict) else {
            break;
        };
        if !matches!(input.next(), Some(Ok((Event::DocumentEnd, _)))) {
            break;
        }
        found.push(doc);
    }
    found
}
