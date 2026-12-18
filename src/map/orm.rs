//! Entities declared in application code, whichever library reads them. A
//! reader fills drafts that point at each other by index. Names that clash
//! between two services are told apart here.

use super::{
    data_links::{Evidence, Kind, Link},
    js::{self, Scripts},
    model::{Column, Model, Relation, Table},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Default)]
pub(super) struct Draft {
    pub name: String,
    pub table: Table,
    pub links: Vec<Reference>,
    /// A second declaration of the same model, e.g. inside a migration.
    pub skip: bool,
}

#[derive(Debug)]
pub(super) struct Reference {
    pub fields: Vec<String>,
    /// Index of the target in the same list of drafts.
    pub to: usize,
    pub references: Vec<String>,
    pub kind: Kind,
    pub cardinality: &'static str,
    pub optional: bool,
    pub on_delete: Option<String>,
}

impl Reference {
    pub fn embedded(field: &str, to: usize, list: bool, optional: bool) -> Self {
        Self {
            fields: vec![field.to_string()],
            to,
            references: Vec::new(),
            kind: Kind::Embedded,
            cardinality: if list { "1:N" } else { "1:1" },
            optional,
            on_delete: None,
        }
    }
}

impl Draft {
    /// The name in the database, as far as the code says.
    pub fn stored(&self) -> &str {
        self.table.stored_as.as_deref().unwrap_or(&self.name)
    }

    pub fn column(&mut self, name: &str) -> Option<&mut Column> {
        self.table.columns.iter_mut().find(|c| c.name == name)
    }

    /// Adds a column unless the class already declares it.
    pub fn add(&mut self, column: Column) {
        if self.column(&column.name).is_none() {
            self.table.columns.push(column);
        }
    }

    pub fn unique(&mut self, columns: Vec<String>) {
        if !columns.is_empty() && !self.table.unique.contains(&columns) {
            self.table.unique.push(columns);
        }
    }

    pub fn index(&mut self, columns: Vec<String>, unique: bool) {
        if unique {
            self.unique(columns);
        } else if !columns.is_empty() && !self.table.indexes.contains(&columns) {
            self.table.indexes.push(columns);
        }
    }
}

/// The entity called `name` that `file` most likely means.
pub(super) fn find(drafts: &[Draft], file: &str, matches: impl Fn(&Draft) -> bool) -> Option<usize> {
    let found: Vec<usize> = (0..drafts.len()).filter(|&i| !drafts[i].skip && matches(&drafts[i])).collect();
    if let [only] = found.as_slice() {
        return Some(*only);
    }
    let files: Vec<&str> = found.iter().map(|&i| drafts[i].table.file.as_str()).collect();
    let closest = js::nearest(file, &files)?;
    found.into_iter().find(|&i| drafts[i].table.file == closest)
}

pub(super) fn commit(drafts: Vec<Draft>, model: &mut Model) {
    let mut ids = Vec::new();
    for draft in &drafts {
        let file = &draft.table.file;
        let folder = file.rsplit_once('/').map_or(file.as_str(), |(dir, _)| dir);
        let id = [draft.name.clone(), format!("{} ({folder})", draft.name), format!("{} ({file})", draft.name), format!("{} ({file}:{})", draft.name, draft.table.line)]
            .into_iter()
            .find(|id| !draft.skip && !model.tables.contains_key(id));
        let Some(id) = id else {
            ids.push(String::new());
            continue;
        };
        model.sources.insert(draft.table.source.clone());
        model.tables.insert(id.clone(), draft.table.clone());
        ids.push(id);
    }
    for (draft, from) in drafts.iter().zip(&ids).filter(|(_, id)| !id.is_empty()) {
        for link in &draft.links {
            let to = &ids[link.to];
            if to.is_empty() {
                continue;
            }
            for (field, reference) in link.fields.iter().zip(&link.references) {
                model.relations.push(Relation {
                    from: format!("{from}.{field}"),
                    to: format!("{to}.{reference}"),
                    on_delete: link.on_delete.clone(),
                });
            }
            model.data_links.push(Link {
                from: from.clone(),
                fields: link.fields.clone(),
                to: to.clone(),
                references: link.references.clone(),
                kind: link.kind,
                cardinality: link.cardinality.to_string(),
                optional: link.optional,
                evidence: Evidence::Declared,
            });
        }
    }
    model.relations.sort();
    model.relations.dedup();
}

/// Delete rules under the name Prisma gives them. The default is left out.
pub(super) fn on_delete(rule: &str) -> Option<String> {
    match rule.to_ascii_uppercase().as_str() {
        "CASCADE" => Some("Cascade".to_string()),
        "SET NULL" => Some("SetNull".to_string()),
        "SET DEFAULT" => Some("SetDefault".to_string()),
        _ => None,
    }
}

/// `VideoTag` as `video_tag`, the default of most mappers.
pub(super) fn snake(name: &str) -> String {
    super::data_links::words(name).join("_")
}

/// Adds the tables that only SQL files describe. Where the application
/// declares the same schema, its migrations are history, not a second schema.
pub(super) fn migrations(project: &Project, model: &mut Model, replay: super::sql::Replay, store: impl Fn(&str) -> Option<String>) {
    let relational = |t: &Table| !matches!(t.store.as_deref(), Some("MongoDB" | "Cassandra"));
    let declared: Vec<&Table> = model.tables.values().filter(|t| relational(t)).collect();
    let owners: BTreeSet<&str> = declared.iter().map(|t| project.owner(&t.file)).collect();
    let names: BTreeSet<String> = model
        .tables
        .iter()
        .filter(|(_, t)| relational(t))
        .map(|(name, t)| t.stored_as.as_deref().unwrap_or(name).to_lowercase())
        .collect();
    let mut kept = BTreeMap::new();
    for (name, mut table) in replay.tables {
        if owners.contains(project.owner(&table.file)) || names.contains(&name.to_lowercase()) || model.tables.contains_key(&name) {
            continue;
        }
        table.store = store(&table.file).or(table.store);
        kept.insert(name, table);
    }
    let known = |end: &str| end.rsplit_once('.').is_some_and(|(table, _)| kept.contains_key(table));
    model.relations.extend(replay.relations.into_iter().filter(|r| known(&r.from) && known(&r.to)));
    let alone = model.tables.is_empty();
    for (name, values) in replay.enums {
        if alone || kept.values().any(|t| t.columns.iter().any(|c| c.ty == name)) {
            model.enums.entry(name).or_insert(values);
        }
    }
    model.tables.extend(kept);
    model.relations.sort();
    model.relations.dedup();
}

/// A short list of literal values reads better than the type they share.
pub(super) fn choices(source: &js::Source, range: &std::ops::Range<usize>) -> Option<String> {
    if !source.punct(range.start, "[") {
        return None;
    }
    let values = source.arguments(range.start).iter().map(|a| source.string(a)).collect::<Option<Vec<_>>>()?;
    let fits = !values.is_empty() && values.len() <= 4 && values.iter().map(|v| v.len()).sum::<usize>() <= 40;
    fits.then(|| values.iter().map(|v| format!("'{v}'")).collect::<Vec<_>>().join(" | "))
}

/// Everything TypeScript readers share.
pub(super) struct Context<'a, 'p> {
    pub scripts: &'a Scripts<'p>,
    /// The database next to a schema file, when only one fits.
    pub store: &'a dyn Fn(&str) -> Option<String>,
}
