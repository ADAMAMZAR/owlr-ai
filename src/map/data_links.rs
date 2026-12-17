//! How tables and documents relate: cardinality, and where the fact comes from.
//!
//! Document databases rarely declare foreign keys, so ids are matched in order
//! of certainty: a declared link, a validator that looks the id up, and last a
//! field named after exactly one collection. The last kind stays marked as a
//! guess.

use super::{documents::Document, model::{Model, Table}, scan::Project};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Reference,
    /// Stored inside the parent.
    Embedded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Evidence {
    Declared,
    /// A field validator reads this collection by id.
    Validator,
    /// Only the field name suggests the target.
    Name,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    /// A table name or a document id, as in the snapshot.
    pub from: String,
    /// The fields that hold the reference. Empty for an implicit join table.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fields: Vec<String>,
    pub to: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub references: Vec<String>,
    pub kind: Kind,
    /// `1:1`, `N:1`, `1:N` or `N:N`, read from `from` to `to`.
    pub cardinality: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub optional: bool,
    pub evidence: Evidence,
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    let mut links = std::mem::take(&mut model.data_links);
    foreign_keys(model, &mut links);
    let names = Names::new(model);
    columns(model, &names, &mut links);
    documents(project, model, &names, &mut links);
    links.sort();
    links.dedup();
    let joins: Vec<String> =
        model.tables.iter().filter(|(name, table)| connects(name, table, &links)).map(|(name, _)| name.clone()).collect();
    for name in joins {
        model.tables.get_mut(&name).unwrap().join = true;
    }
    model.data_links = links;
}

/// Relations replayed from SQL. Prisma already emitted its own.
fn foreign_keys(model: &Model, links: &mut Vec<Link>) {
    let mut keys: BTreeMap<(&str, &str), Vec<(&str, &str)>> = BTreeMap::new();
    for relation in &model.relations {
        let (Some((from, column)), Some((to, reference))) = (relation.from.rsplit_once('.'), relation.to.rsplit_once('.')) else {
            continue;
        };
        if model.tables.get(from).is_some_and(|t| t.source == "sql") && model.tables.contains_key(to) {
            keys.entry((from, to)).or_default().push((column, reference));
        }
    }
    for ((from, to), pairs) in keys {
        let table = &model.tables[from];
        let references: BTreeSet<_> = pairs.iter().map(|(_, reference)| reference).collect();
        // Different target columns are one composite key. The same target
        // column twice is two relations, e.g. sender and recipient.
        let composite = pairs.len() > 1 && references.len() == pairs.len();
        for group in pairs.chunks(if composite { pairs.len() } else { 1 }) {
            let fields: Vec<String> = group.iter().map(|(column, _)| column.to_string()).collect();
            links.push(Link {
                from: from.to_string(),
                cardinality: if table.is_unique(&fields) { "1:1" } else { "N:1" }.to_string(),
                optional: table.columns.iter().any(|c| c.optional && fields.contains(&c.name)),
                fields,
                to: to.to_string(),
                references: group.iter().map(|(_, reference)| reference.to_string()).collect(),
                kind: Kind::Reference,
                evidence: Evidence::Declared,
            });
        }
    }
}

/// Columns that hold an id without a declared relation.
fn columns(model: &Model, names: &Names, links: &mut Vec<Link>) {
    // Both lists of a many-to-many relation are keys, though only one links.
    let used: BTreeSet<(&str, &str)> = links
        .iter()
        .flat_map(|l| l.fields.iter().map(|f| (l.from.as_str(), f.as_str())))
        .chain(model.relations.iter().filter_map(|r| r.from.rsplit_once('.')))
        .collect();
    let mut found = Vec::new();
    for (name, table) in &model.tables {
        for column in &table.columns {
            if used.contains(&(name, &column.name)) || table.primary == [column.name.as_str()] {
                continue;
            }
            let Some(words) = id_words(&column.name) else { continue };
            let Some(to) = names.find(&words, column.object_id, name).filter(|to| model.tables.contains_key(*to)) else {
                continue;
            };
            let target = &model.tables[to];
            let [key] = target.primary.as_slice() else { continue };
            let same = target.store == table.store
                && target.columns.iter().any(|c| c.name == *key && id_type(&c.ty) == id_type(&column.ty) && c.object_id == column.object_id);
            // In MongoDB a plain string such as `stripeCustomerId` is not a key.
            if !same || (table.store.as_deref() == Some("MongoDB") && !column.object_id) {
                continue;
            }
            let fields = vec![column.name.clone()];
            found.push(Link {
                from: name.clone(),
                cardinality: cardinality(column.ty.ends_with("[]"), table.is_unique(&fields)),
                fields,
                to: to.to_string(),
                references: vec![key.clone()],
                kind: Kind::Reference,
                optional: column.optional,
                evidence: Evidence::Name,
            });
        }
    }
    links.extend(found);
}

fn documents(project: &Project, model: &Model, names: &Names, links: &mut Vec<Link>) {
    let docs = &model.document_models;
    let mut lookups: BTreeMap<(&str, &str), Option<String>> = BTreeMap::new();
    for (id, doc) in docs {
        for (field, class) in &doc.lookups {
            let target = project
                .python
                .get(&doc.file)
                .and_then(|unit| unit.resolve(project, &doc.file, class))
                .filter(|target| docs.contains_key(target))
                .or_else(|| names.class(class).map(str::to_string));
            lookups.insert((id, field), target);
        }
    }
    // A validator on a subclass checks the field it inherits. Closest first:
    // the class itself, its bases, then the classes derived from it.
    let base = |id: &str| docs.get(id).and_then(|d| d.extends.as_deref());
    let lookup = |id: &str, field: &str| -> Option<String> {
        let bases = std::iter::successors(Some(id), |id| base(id)).take(16);
        let family = bases.clone().last().unwrap_or(id);
        let derived = docs.keys().map(String::as_str).filter(|other| {
            std::iter::successors(base(other), |id| base(id)).take(16).any(|ancestor| ancestor == family)
        });
        bases.chain(derived).find_map(|id| lookups.get(&(id, field)).cloned().flatten())
    };
    for (id, doc) in docs {
        for field in &doc.fields {
            let list = container(&field.ty);
            let fields = vec![field.name.clone()];
            let unique = unique(doc, field.alias.as_ref().unwrap_or(&field.name))
                || field.constraints.iter().any(|c| c == "unique");
            let mut link = Link {
                from: id.clone(),
                fields,
                to: String::new(),
                references: Vec::new(),
                kind: Kind::Reference,
                cardinality: cardinality(list, unique),
                optional: field.ty.contains("Optional[") || field.ty.contains("None"),
                evidence: Evidence::Declared,
            };
            match (&field.target, field.relation.as_deref()) {
                (Some(target), Some("embedded")) => {
                    link.to.clone_from(target);
                    link.kind = Kind::Embedded;
                    link.cardinality = if list { "1:N" } else { "1:1" }.to_string();
                    // `patient: { id, name }` copies part of another document
                    // and keeps its id.
                    let key = docs[target].fields.iter().find(|f| {
                        f.ty.contains("ObjectId") && [Some(f.name.as_str()), f.alias.as_deref()].iter().flatten().any(|n| matches!(*n, "id" | "_id"))
                    });
                    if let Some(key) = key
                        && let Some(to) = names.find(&words(&field.name), true, id).filter(|to| docs.contains_key(*to))
                    {
                        links.push(Link {
                            fields: vec![format!("{}.{}", field.name, key.name)],
                            to: to.to_string(),
                            kind: Kind::Reference,
                            cardinality: cardinality(list, unique),
                            evidence: Evidence::Name,
                            ..link.clone()
                        });
                    }
                }
                // The other side of a link. It stores nothing.
                (Some(target), Some("backlink")) => {
                    let declared = docs.get(target).is_some_and(|d| {
                        d.fields.iter().any(|f| f.relation.as_deref() == Some("link") && f.target.as_ref() == Some(id))
                    });
                    if declared {
                        continue;
                    }
                    link.to.clone_from(target);
                    link.cardinality = if list { "1:N" } else { "1:1" }.to_string();
                }
                (Some(target), _) => link.to.clone_from(target),
                (None, _) if matches!(field.name.as_str(), "id" | "_id") => continue,
                (None, _) => {
                    let object_id = field.ty.contains("ObjectId");
                    if let Some(target) = lookup(id, &field.name) {
                        link.evidence = Evidence::Validator;
                        link.to = target;
                    } else {
                        // An ObjectId is a key even when the field is just `room`.
                        let words = id_words(&field.name).or_else(|| object_id.then(|| words(&field.name)));
                        let Some(target) = words
                            .filter(|_| object_id || field.ty.contains("str"))
                            .and_then(|words| names.find(&words, object_id, id))
                            .filter(|target| docs.contains_key(*target))
                        else {
                            continue;
                        };
                        link.evidence = Evidence::Name;
                        link.to = target.to_string();
                    }
                }
            }
            links.push(link);
        }
    }
}

fn cardinality(list: bool, unique: bool) -> String {
    if list { "N:N" } else if unique { "1:1" } else { "N:1" }.to_string()
}

fn container(ty: &str) -> bool {
    ty.split(|c: char| !c.is_alphanumeric() && c != '_').any(|word| {
        matches!(word, "List" | "list" | "Set" | "set" | "Sequence" | "Tuple" | "tuple" | "Dict" | "dict" | "Mapping")
    })
}

fn unique(doc: &Document, field: &str) -> bool {
    doc.indexes.iter().any(|index| {
        index.strip_suffix(" · unique").is_some_and(|keys| !keys.contains(',') && keys.split(' ').next() == Some(field))
    })
}

/// A table whose key is made of references to other tables, and that nothing
/// references in turn, only connects them.
fn connects(name: &str, table: &Table, links: &[Link]) -> bool {
    if table.embedded || links.iter().any(|l| l.to == name) {
        return false;
    }
    let outgoing: Vec<_> = links.iter().filter(|l| l.from == name && l.kind == Kind::Reference).collect();
    let connecting = |key: &Vec<String>| {
        key.len() > 1
            && key.iter().all(|column| outgoing.iter().any(|l| l.fields.contains(column)))
            && outgoing.iter().filter(|l| l.fields.iter().all(|f| key.contains(f))).count() > 1
    };
    let own = table.columns.iter().filter(|c| !outgoing.iter().any(|l| l.fields.contains(&c.name))).count();
    own <= 5 && (connecting(&table.primary) || table.unique.iter().any(connecting))
}

/// Lowercase words of `created_by`, `createdBy` or `XMLHeader`.
pub(super) fn words(name: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let chars: Vec<char> = name.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        let boundary = c.is_uppercase()
            && i > 0
            && (!chars[i - 1].is_uppercase() || chars.get(i + 1).is_some_and(|next| next.is_lowercase()));
        if !c.is_alphanumeric() || boundary {
            words.push(String::new());
        }
        if c.is_alphanumeric() {
            words.last_mut().unwrap().extend(c.to_lowercase());
        }
    }
    words.retain(|word| !word.is_empty());
    words
}

/// The words before `_id`, `Id`, `_ids` or `Ids`. None when nothing precedes.
fn id_words(name: &str) -> Option<Vec<String>> {
    let mut words = words(name);
    let last = words.pop()?;
    (matches!(last.as_str(), "id" | "ids") && !words.is_empty()).then_some(words)
}

pub(super) fn singular(word: &str) -> String {
    if let Some(stem) = word.strip_suffix("ies").filter(|s| s.len() > 1) {
        return format!("{stem}y");
    }
    for ending in ["sses", "shes", "ches", "xes"] {
        if word.ends_with(ending) {
            return word[..word.len() - 2].to_string();
        }
    }
    match word.strip_suffix('s') {
        Some(stem) if stem.len() > 1 && !stem.ends_with(['s', 'u', 'i']) => stem.to_string(),
        _ => word.to_string(),
    }
}

/// `SERIAL` and `INTEGER` hold the same values.
fn id_type(ty: &str) -> String {
    let base = ty.trim_end_matches("[]").split(['(', ' ']).next().unwrap_or("").to_ascii_lowercase();
    match base.as_str() {
        "serial" | "int" | "int4" | "integer" => "int".to_string(),
        "bigserial" | "int8" | "bigint" => "bigint".to_string(),
        "varchar" | "character" | "char" | "text" => "text".to_string(),
        _ => base,
    }
}

/// Every name a table or collection answers to.
#[derive(Default)]
struct Names {
    aliases: BTreeMap<Vec<String>, BTreeSet<String>>,
    classes: BTreeMap<String, BTreeSet<String>>,
}

impl Names {
    fn new(model: &Model) -> Self {
        let mut names = Self::default();
        for (id, table) in model.tables.iter().filter(|(_, t)| !t.embedded) {
            // `User (services/billing)` still answers to `User`.
            names.add(id.split(" (").next().unwrap_or(id), id);
            if let Some(stored) = &table.stored_as {
                names.add(stored, id);
            }
        }
        for (id, doc) in model.document_models.iter().filter(|(_, d)| !d.embedded) {
            names.classes.entry(doc.name.clone()).or_default().insert(id.clone());
            // Several classes can write to one collection. Its base speaks for it.
            let shared = doc.extends.as_ref().and_then(|base| model.document_models.get(base)).is_some_and(|base| {
                !base.embedded && (doc.collection.is_none() || doc.collection == base.collection)
            });
            names.add(&doc.name, id);
            if let Some(collection) = doc.collection.as_ref().filter(|_| !shared) {
                names.add(collection, id);
            }
        }
        names
    }

    fn add(&mut self, name: &str, id: &str) {
        let mut key = words(name);
        if let Some(last) = key.last_mut() {
            *last = singular(last);
            self.aliases.entry(key).or_default().insert(id.to_string());
        }
    }

    fn class(&self, name: &str) -> Option<&str> {
        single(self.classes.get(name.rsplit('.').next()?)?)
    }

    /// The only entity called like this. With `role`, the name may start with
    /// one: `payer_user` is a `user`. An `order_id` on `order` itself is its
    /// own key, while `parent_order_id` is a reference.
    fn find(&self, words: &[String], role: bool, owner: &str) -> Option<&str> {
        let mut words = words.to_vec();
        let last = words.last_mut()?;
        *last = singular(last);
        let (start, ids) =
            (0..if role { words.len() } else { 1 }).find_map(|start| Some((start, self.aliases.get(&words[start..])?)))?;
        single(ids).filter(|id| start > 0 || *id != owner)
    }
}

fn single(ids: &BTreeSet<String>) -> Option<&str> {
    ids.first().filter(|_| ids.len() == 1).map(String::as_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::map::model::{Column, Relation};

    fn table(columns: &[(&str, &str)], primary: &[&str]) -> Table {
        Table {
            source: "sql".into(),
            columns: columns.iter().map(|(name, ty)| Column { name: name.to_string(), ty: ty.to_string(), ..Column::default() }).collect(),
            primary: primary.iter().map(|s| s.to_string()).collect(),
            ..Table::default()
        }
    }

    #[test]
    fn splits_and_singularizes_names() {
        assert_eq!(words("changedByUserId"), ["changed", "by", "user", "id"]);
        assert_eq!(words("ASLRichiedente"), ["asl", "richiedente"]);
        assert_eq!(id_words("availability_slot_id").unwrap(), ["availability", "slot"]);
        assert_eq!(id_words("id"), None);
        for (many, one) in [("categories", "category"), ("boxes", "box"), ("users", "user"), ("status", "status"), ("addresses", "address"), ("msg", "msg")] {
            assert_eq!(singular(many), one);
        }
    }

    #[test]
    fn keys_decide_the_cardinality_and_find_join_tables() {
        let mut model = Model::default();
        model.tables.insert("users".into(), table(&[("id", "SERIAL")], &["id"]));
        model.tables.insert("tags".into(), table(&[("id", "SERIAL")], &["id"]));
        model.tables.insert("user_tags".into(), table(&[("user_id", "INT"), ("tag_id", "INT")], &["user_id", "tag_id"]));
        let mut profile = table(&[("id", "SERIAL"), ("user_id", "INT"), ("stripe_user_id", "TEXT"), ("tag_id", "INT")], &["id"]);
        profile.unique = vec![vec!["user_id".into()]];
        model.tables.insert("profiles".into(), profile);
        for (from, to) in [("user_tags.user_id", "users.id"), ("user_tags.tag_id", "tags.id"), ("profiles.user_id", "users.id")] {
            model.relations.push(Relation { from: from.into(), to: to.into(), on_delete: None });
        }
        let project = Project::load(tempfile::tempdir().unwrap().path()).unwrap();
        scan(&project, &mut model);
        let links: Vec<_> =
            model.data_links.iter().map(|l| format!("{}.{} {} {} {:?}", l.from, l.fields[0], l.cardinality, l.to, l.evidence)).collect();
        assert_eq!(
            links,
            [
                "profiles.tag_id N:1 tags Name",
                "profiles.user_id 1:1 users Declared",
                "user_tags.tag_id N:1 tags Declared",
                "user_tags.user_id N:1 users Declared"
            ]
        );
        assert_eq!(model.tables.iter().filter(|(_, t)| t.join).map(|(n, _)| n.as_str()).collect::<Vec<_>>(), ["user_tags"]);
    }
}
