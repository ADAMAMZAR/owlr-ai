//! Python document schemas. Only explicit Beanie documents and their reachable
//! embedded Pydantic types enter Data. No database or project code is executed.
use super::{
    model::Model,
    native::ident,
    python::{Unit, argument, assignment, attr, children, members, text},
    scan::Project,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub name: String,
    pub file: String,
    pub line: usize,
    pub embedded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    pub fields: Vec<Field>,
    pub indexes: Vec<String>,
    pub accesses: Vec<Access>,
    /// The document class this one derives from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extends: Option<String>,
    /// Fields whose validator looks an id up in another document: field and
    /// class name, as written. Resolved into links, never exported.
    #[serde(skip)]
    pub lookups: Vec<(String, String)>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    #[serde(rename = "type")]
    pub ty: String,
    pub line: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    pub constraints: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relation: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Access {
    pub file: String,
    pub line: usize,
    pub operation: String,
}

impl Document {
    pub fn shape(&self) -> Self {
        let mut d = self.clone();
        d.accesses.clear();
        d.line = 0;
        for f in &mut d.fields {
            f.line = 0;
        }
        d
    }
}

fn name_literal(s: &str, n: Node) -> Option<String> {
    if n.kind() != "string" {
        return None;
    }
    let v = super::native::quoted(text(s, n))?;
    (v.len() <= 128 && !v.is_empty() && v.chars().all(|c| c.is_alphanumeric() || "_-.".contains(c)))
        .then(|| v.into())
}

fn index(s: &str, n: Node) -> Option<String> {
    let unique = argument(s, n, "unique").is_some_and(|v| text(s, v) == "True");
    let keys = if n.kind() == "call" {
        if attr(s, n, "function")?.rsplit('.').next()? != "IndexModel" {
            return None;
        }
        argument(s, n, "keys").or_else(|| n.child_by_field_name("arguments")?.named_child(0))?
    } else {
        n
    };
    let names = if keys.kind() == "list" {
        children(keys)
            .map(|key| {
                if key.kind() != "tuple" {
                    return name_literal(s, key);
                }
                let name = name_literal(s, key.named_child(0)?)?;
                let direction = match text(s, key.named_child(1)?).rsplit('.').next()? {
                    "ASCENDING" | "1" => "asc",
                    "DESCENDING" | "-1" => "desc",
                    "TEXT" | "'text'" | "\"text\"" => "text",
                    _ => return None,
                };
                Some(format!("{name} {direction}"))
            })
            .collect::<Option<Vec<_>>>()?
            .join(", ")
    } else {
        name_literal(s, keys)?
    };
    (!names.is_empty()).then(|| {
        if unique {
            format!("{names} · unique")
        } else {
            names
        }
    })
}

fn constraints(s: &str, call: Node, field: &mut Field) {
    for key in [
        "gt",
        "lt",
        "ge",
        "le",
        "min_length",
        "max_length",
        "multiple_of",
        "max_digits",
        "decimal_places",
        "unique",
        "frozen",
    ] {
        if let Some(value) = argument(s, call, key) {
            let v = text(s, value);
            if v == "True" {
                field.constraints.push(key.into());
            } else if v.len() <= 24 && v.chars().all(|c| c.is_ascii_digit() || ".-".contains(c)) {
                field.constraints.push(format!("{key}={v}"));
            }
        }
    }
    if let Some(alias) = argument(s, call, "alias").and_then(|n| name_literal(s, n)) {
        field.alias = Some(alias);
    }
}

// Retain type names and containers, never default values or arbitrary expressions.
fn field(s: &str, a: Node, doc: &mut Document) -> Option<Field> {
    let name = attr(s, a, "left")?;
    let ty = a.child_by_field_name("type")?;
    let raw = text(s, ty).trim();
    if !ident(name) || name.starts_with('_') || raw.contains("ClassVar[") || raw.len() > 2048 {
        return None;
    }
    let mut f = Field {
        name: name.into(),
        line: a.start_position().row + 1,
        ..Default::default()
    };
    let mut indexed = false;
    let mut stack = vec![ty];
    while let Some(n) = stack.pop() {
        if n.kind() == "call" {
            let fun = attr(s, n, "function")?.rsplit('.').next()?;
            if matches!(fun, "Indexed" | "Field") {
                indexed |= fun == "Indexed";
                constraints(s, n, &mut f);
            }
        }
        stack.extend(children(n));
    }
    if let Some(value) = a.child_by_field_name("right") {
        if attr(s, value, "function").is_some_and(|fun| fun.rsplit('.').next() == Some("Field")) {
            constraints(s, value, &mut f);
        }
        if text(s, value) == "None" {
            f.constraints.push("default null".into());
        }
    }
    if indexed {
        let name = f.alias.as_ref().unwrap_or(&f.name);
        doc.indexes
            .push(if f.constraints.iter().any(|c| c == "unique") {
                format!("{name} · unique")
            } else {
                name.clone()
            });
    }
    // The comma in a nested type such as Annotated[dict[str, int], ...]
    // belongs to the field, not to the annotation metadata.
    let raw = raw
        .strip_prefix("Annotated[")
        .or_else(|| raw.strip_prefix("Indexed("))
        .map_or(raw, |body| {
            let mut depth = 0;
            for (i, c) in body.char_indices() {
                match c {
                    '(' | '[' => depth += 1,
                    ',' | ')' | ']' if depth == 0 => return &body[..i],
                    ')' | ']' => depth -= 1,
                    _ => {}
                }
            }
            body
        });
    let raw = raw.trim_matches(['\'', '"']);
    f.ty = if raw.contains("Literal[") {
        "Literal".into()
    } else if raw
        .chars()
        .all(|c| c.is_alphanumeric() || "_[]|., '\"\r\n\t".contains(c))
    {
        raw.split_whitespace().collect::<Vec<_>>().join(" ")
    } else {
        "dynamic".into()
    };
    Some(f)
}

/// `@field_validator("room")` around `Room.get(v)` or `Room.find_one(Room.id == v)`
/// says which collection the stored id belongs to.
fn lookups(s: &str, item: Node, doc: &mut Document) {
    if item.kind() != "decorated_definition" {
        return;
    }
    let names: Vec<&str> = children(item)
        .filter(|n| n.kind() == "decorator")
        .filter_map(|n| n.named_child(0))
        .filter(|call| {
            attr(s, *call, "function").is_some_and(|f| matches!(f.rsplit('.').next(), Some("field_validator" | "validator")))
        })
        .filter_map(|call| call.child_by_field_name("arguments"))
        .flat_map(children)
        .filter(|n| n.kind() == "string")
        .filter_map(|n| super::native::quoted(text(s, n)))
        .filter(|name| ident(name))
        .collect();
    let Some(body) = item.child_by_field_name("definition").filter(|_| !names.is_empty()) else { return };
    let mut first: Option<(usize, &str)> = None;
    let mut stack = vec![body];
    while let Some(n) = stack.pop() {
        if n.kind() == "call"
            && let Some((target, method)) = attr(s, n, "function").and_then(|f| f.rsplit_once('.'))
            && target.split('.').all(ident)
            && target.rsplit('.').next().is_some_and(|t| t.starts_with(char::is_uppercase))
            && (method == "get"
                || (method == "find_one"
                    && n.child_by_field_name("arguments").is_some_and(|a| {
                        let id = format!("{target}.id");
                        children(a).any(|c| text(s, c).strip_prefix(&id).is_some_and(|rest| rest.trim_start().starts_with("==")))
                    })))
            && first.is_none_or(|(at, _)| n.start_byte() < at)
        {
            first = Some((n.start_byte(), target));
        }
        stack.extend(children(n));
    }
    if let Some((_, target)) = first {
        doc.lookups.extend(names.into_iter().map(|name| (name.to_string(), target.to_string())));
    }
}

impl Unit {
    fn base(&self, base: &str) -> Option<bool> {
        let (key, tail) = base.split_once('.').unwrap_or((base, ""));
        let (module, item) = self.imports.get(key)?;
        let name = if item.is_empty() {
            tail
        } else if tail.is_empty() {
            item.as_str()
        } else {
            return None;
        };
        match (module.split('.').next()?, name) {
            ("beanie", "Document") => Some(false),
            ("pydantic", "BaseModel") => Some(true),
            _ => None,
        }
    }
    pub(super) fn class(&mut self, file: &str, s: &str, n: Node) -> Option<()> {
        let bases: Vec<String> = children(n.child_by_field_name("superclasses")?)
            .filter(|node| matches!(node.kind(), "identifier" | "attribute"))
            .map(|b| text(s, b).to_string())
            .collect();
        if bases.is_empty() {
            return None;
        }
        let name = attr(s, n, "name")?;
        let mut doc = Document {
            name: name.into(),
            file: file.into(),
            line: n.start_position().row + 1,
            ..Default::default()
        };
        for item in members(n) {
            if let Some(a) = assignment(item)
                && let Some(f) = field(s, a, &mut doc)
            {
                doc.fields.push(f);
            }
            lookups(s, item, &mut doc);
            if item.kind() == "class_definition" && attr(s, item, "name") == Some("Settings") {
                for setting in members(item).filter_map(assignment) {
                    let Some(v) = setting.child_by_field_name("right") else {
                        continue;
                    };
                    match attr(s, setting, "left") {
                        Some("name") => doc.collection = name_literal(s, v),
                        Some("indexes") if matches!(v.kind(), "list" | "tuple") => {
                            doc.indexes.extend(children(v).filter_map(|n| index(s, n)))
                        }
                        _ => (),
                    }
                }
            }
        }
        doc.indexes.sort();
        doc.indexes.dedup();
        self.classes.push((bases, doc));
        Some(())
    }

    pub(super) fn call(&mut self, file: &str, s: &str, n: Node) -> Option<()> {
        let func = n.child_by_field_name("function")?;
        let method = attr(s, func, "attribute")?;
        let object = func.child_by_field_name("object")?;
        let mode = match method {
            "get" | "find" | "find_one" | "find_all" | "aggregate" | "count" | "distinct"
            | "all" => "read",
            "insert" | "insert_one" | "insert_many" | "save" | "replace" | "replace_many"
            | "delete" | "delete_all" | "update" | "update_all" | "create" | "upsert"
            | "save_changes" => "write",
            _ => return None,
        };
        let name = if object.kind() == "call" {
            let target = attr(s, object, "function")?;
            target
                .strip_suffix(".find")
                .or_else(|| target.strip_suffix(".find_one"))
                .unwrap_or(target)
        } else {
            text(s, object)
        };
        if name.split('.').count() > 2 || !name.split('.').all(ident) {
            return None;
        }
        self.accesses.push((
            name.into(),
            Access {
                file: file.into(),
                line: n.start_position().row + 1,
                operation: format!("{mode} · {method}"),
            },
        ));
        Some(())
    }
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    let mut docs = BTreeMap::<String, Document>::new();
    let mut pending = Vec::new();
    for (file, unit) in &project.python {
        for (bases, d) in &unit.classes {
            let id = format!("{file}#{}", d.name);
            if let Some(embedded) = bases.iter().find_map(|b| unit.base(b)) {
                docs.insert(
                    id,
                    Document {
                        embedded,
                        ..d.clone()
                    },
                );
            } else {
                let parents = bases
                    .iter()
                    .filter_map(|b| unit.resolve(project, file, b))
                    .collect::<Vec<_>>();
                if !parents.is_empty() {
                    pending.push((id, parents, d));
                }
            }
        }
    }
    if !docs.values().any(|d| !d.embedded) {
        return;
    }
    // Bounded propagation also terminates on erroneous inheritance cycles.
    for _ in 0..16 {
        let start = docs.len();
        pending.retain(|(id, parents, d)| {
            let Some((origin, parent)) = parents.iter().find_map(|id| docs.get_key_value(id)) else {
                return true;
            };
            let mut doc = (*d).clone();
            doc.extends = Some(origin.clone());
            doc.embedded = parent.embedded;
            let mut fields: Vec<_> = parent
                .fields
                .iter()
                .filter(|pf| !doc.fields.iter().any(|f| f.name == pf.name))
                .cloned()
                .collect();
            for f in &mut fields {
                f.file.get_or_insert_with(|| parent.file.clone());
            }
            fields.append(&mut doc.fields);
            doc.fields = fields;
            docs.insert(id.clone(), doc);
            false
        });
        if start == docs.len() {
            break;
        }
    }
    let mut reachable = BTreeSet::new();
    let mut queue = docs
        .iter()
        .filter_map(|(id, d)| (!d.embedded).then_some(id.clone()))
        .collect::<Vec<_>>();
    while let Some(id) = queue.pop() {
        if !reachable.insert(id.clone()) {
            continue;
        }
        let mut doc = docs[&id].clone();
        for field in &mut doc.fields {
            let file = field.file.as_ref().unwrap_or(&doc.file);
            let unit = &project.python[file];
            let candidates = field
                .ty
                .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.')
                .filter(|s| !s.is_empty())
                .filter_map(|name| unit.resolve(project, file, name))
                .filter(|key| docs.contains_key(key))
                .collect::<BTreeSet<_>>();
            if candidates.len() != 1 {
                continue;
            }
            let target = candidates.into_iter().next().unwrap();
            let kind = if field.ty.contains("BackLink[") {
                "backlink"
            } else if field.ty.contains("Link[") {
                "link"
            } else if docs[&target].embedded {
                "embedded"
            } else {
                continue;
            };
            queue.push(target.clone());
            field.target = Some(target);
            field.relation = Some(kind.into());
        }
        docs.insert(id, doc);
    }
    docs.retain(|id, _| reachable.contains(id));
    for (file, unit) in &project.python {
        for (name, access) in &unit.accesses {
            if let Some(id) = unit.resolve(project, file, name)
                && let Some(doc) = docs.get_mut(&id)
                && !doc.embedded
            {
                doc.accesses.push(access.clone());
            }
        }
    }
    for doc in docs.values_mut() {
        doc.accesses.sort();
        doc.accesses.dedup();
    }
    model.sources.insert("beanie".into());
    model.document_models = docs;
}
