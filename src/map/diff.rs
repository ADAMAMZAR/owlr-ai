//! The structural difference between two snapshots.

use super::model::{Finding, Model, Navigation, Page, Relation, Rename, Route};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Default, Serialize)]
pub struct Difference {
    pub added: Section,
    pub removed: Section,
    pub changed: Changed,
    pub summary: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<String>,
    /// New or dropped tables with their columns.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub tables: BTreeMap<String, Vec<String>>,
    /// Columns of tables present in both snapshots.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub columns: BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub enums: BTreeMap<String, Vec<String>>,
    /// Members of enums present in both snapshots. Members are compared as a
    /// set, so reordering them is not a change.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub enum_values: BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub relations: Vec<Relation>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub routes: Vec<Route>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pages: Vec<Page>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub navigation: Vec<Navigation>,
    /// Module → dependencies that appeared or disappeared (a new module is
    /// listed with all its dependencies).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub modules: BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub findings: Vec<Finding>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<(String, String, super::evidence::Relation)>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub renamed_columns: Vec<Rename>,
    /// `Table.column`: `old type` → `new type`.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub column_types: Vec<(String, String, String)>,
    /// Routes whose handler moved: key, old handler, new handler.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub handlers: Vec<(String, String, String)>,
}

pub fn compare(old: &Model, new: &Model) -> Difference {
    let mut d = Difference::default();
    tables(old, new, &mut d);
    for (id, model) in &new.document_models {
        match old.document_models.get(id) {
            None => d.added.documents.push(id.clone()),
            Some(before) if before.shape() != model.shape() => d.changed.documents.push(id.clone()),
            _ => {}
        }
    }
    d.removed.documents.extend(old.document_models.keys().filter(|id| !new.document_models.contains_key(*id)).cloned());
    for (name, values) in &new.enums {
        if !old.enums.contains_key(name) {
            d.added.enums.insert(name.clone(), values.clone());
        }
    }
    for (name, values) in &old.enums {
        if !new.enums.contains_key(name) {
            d.removed.enums.insert(name.clone(), values.clone());
        }
    }
    for (name, after) in &new.enums {
        if let Some(before) = old.enums.get(name) {
            let (added, removed) = set_difference(before, after);
            if !added.is_empty() {
                d.added.enum_values.insert(name.clone(), added);
            }
            if !removed.is_empty() {
                d.removed.enum_values.insert(name.clone(), removed);
            }
        }
    }
    // A renamed column renames its relations too: compare them after the rename.
    let renamed = |relation: &Relation| {
        let mut relation = relation.clone();
        for rename in &d.changed.renamed_columns {
            let (from, to) = (format!("{}.{}", rename.table, rename.from), format!("{}.{}", rename.table, rename.to));
            if relation.from == from {
                relation.from.clone_from(&to);
            }
            if relation.to == from {
                relation.to.clone_from(&to);
            }
        }
        relation
    };
    let old_relations: Vec<Relation> = old.relations.iter().map(renamed).collect();
    (d.added.relations, d.removed.relations) = set_difference(&old_relations, &new.relations);

    let old_routes: BTreeMap<_, _> = old.routes.iter().map(|r| (r.identity(), r)).collect();
    let new_routes: BTreeMap<_, _> = new.routes.iter().map(|r| (r.identity(), r)).collect();
    for (key, route) in &new_routes {
        match old_routes.get(key) {
            None => d.added.routes.push((*route).clone()),
            Some(before) if before.handler != route.handler => {
                let mut label = route.key();
                if new.routes.iter().any(|r| {
                    r.protocol() == route.protocol() && r.method == route.method
                        && r.path == route.path && r.file != route.file
                }) {
                    label = format!("{label} ({})", route.file);
                }
                d.changed.handlers.push((label, before.handler.clone(), route.handler.clone()));
            }
            Some(_) => {}
        }
    }
    d.removed.routes = old_routes.iter().filter(|(k, _)| !new_routes.contains_key(*k)).map(|(_, r)| (*r).clone()).collect();

    let old_pages: BTreeSet<_> = old.pages.iter().map(|p| (&p.package, &p.path)).collect();
    let new_pages: BTreeSet<_> = new.pages.iter().map(|p| (&p.package, &p.path)).collect();
    d.added.pages = new.pages.iter().filter(|p| !old_pages.contains(&(&p.package, &p.path))).cloned().collect();
    d.removed.pages = old.pages.iter().filter(|p| !new_pages.contains(&(&p.package, &p.path))).cloned().collect();
    let edge = |n: &Navigation| (n.package.clone(), n.from.clone(), n.to.clone());
    let old_edges: BTreeSet<_> = old.navigation.iter().map(edge).collect();
    let new_edges: BTreeSet<_> = new.navigation.iter().map(edge).collect();
    d.added.navigation = new.navigation.iter().filter(|n| !old_edges.contains(&edge(n))).cloned().collect();
    d.removed.navigation = old.navigation.iter().filter(|n| !new_edges.contains(&edge(n))).cloned().collect();

    d.added.modules = module_difference(&old.modules, &new.modules);
    d.removed.modules = module_difference(&new.modules, &old.modules);
    if old.graph_version == 1 && new.graph_version == 1 {
        let facts = |m: &Model| m.dependencies.iter().filter(|e| !e.candidate)
            .map(|e| (e.from.clone(), e.to.clone(), e.kind)).collect::<Vec<_>>();
        (d.added.dependencies, d.removed.dependencies) = set_difference(&facts(old), &facts(new));
    }
    (d.added.findings, d.removed.findings) = set_difference(&old.findings, &new.findings);
    d.summary = summary(&d, old, new);
    d
}

fn tables(old: &Model, new: &Model, d: &mut Difference) {
    let names = |m: &Model, t: &str| -> Vec<String> { m.tables[t].columns.iter().map(|c| c.name.clone()).collect() };
    for table in new.tables.keys().filter(|t| !old.tables.contains_key(*t)) {
        d.added.tables.insert(table.clone(), names(new, table));
    }
    for table in old.tables.keys().filter(|t| !new.tables.contains_key(*t)) {
        d.removed.tables.insert(table.clone(), names(old, table));
    }
    let known: BTreeSet<&Rename> = old.renames.iter().collect();
    for (table, after) in new.tables.iter().filter(|(t, _)| old.tables.contains_key(*t)) {
        let before = &old.tables[table];
        let mut removed: Vec<&str> = before
            .columns
            .iter()
            .filter(|c| !after.columns.iter().any(|a| a.name == c.name))
            .map(|c| c.name.as_str())
            .collect();
        let mut added: Vec<&str> = after
            .columns
            .iter()
            .filter(|c| !before.columns.iter().any(|b| b.name == c.name))
            .map(|c| c.name.as_str())
            .collect();
        // A migration that renames the column is proof.
        for rename in new.renames.iter().filter(|r| &r.table == table && !known.contains(r)) {
            if removed.contains(&rename.from.as_str()) && added.contains(&rename.to.as_str()) {
                removed.retain(|c| *c != rename.from);
                added.retain(|c| *c != rename.to);
                d.changed.renamed_columns.push(rename.clone());
            }
        }
        // Without one, a single column swapped for another of the same type is
        // most likely a rename.
        if let ([from], [to]) = (removed.as_slice(), added.as_slice()) {
            let ty = |t: &super::model::Table, n: &str| t.columns.iter().find(|c| c.name == n).map(|c| c.ty.clone());
            if ty(before, from) == ty(after, to) {
                d.changed.renamed_columns.push(Rename {
                    table: table.clone(),
                    from: (*from).to_string(),
                    to: (*to).to_string(),
                    evidence: "same type, no migration found".to_string(),
                });
                removed.clear();
                added.clear();
            }
        }
        if !added.is_empty() {
            d.added.columns.insert(table.clone(), added.iter().map(|c| c.to_string()).collect());
        }
        if !removed.is_empty() {
            d.removed.columns.insert(table.clone(), removed.iter().map(|c| c.to_string()).collect());
        }
        for column in &after.columns {
            if let Some(previous) = before.columns.iter().find(|c| c.name == column.name)
                && previous.ty != column.ty
            {
                d.changed.column_types.push((format!("{table}.{}", column.name), previous.ty.clone(), column.ty.clone()));
            }
        }
    }
}

fn set_difference<T: Ord + Clone>(old: &[T], new: &[T]) -> (Vec<T>, Vec<T>) {
    let old_set: BTreeSet<&T> = old.iter().collect();
    let new_set: BTreeSet<&T> = new.iter().collect();
    (
        new_set.difference(&old_set).map(|t| (*t).clone()).collect(),
        old_set.difference(&new_set).map(|t| (*t).clone()).collect(),
    )
}

fn module_difference(
    base: &BTreeMap<String, BTreeSet<String>>,
    other: &BTreeMap<String, BTreeSet<String>>,
) -> BTreeMap<String, Vec<String>> {
    let empty = BTreeSet::new();
    other
        .iter()
        .filter_map(|(module, dependencies)| {
            let before = base.get(module);
            let new: Vec<String> = dependencies.difference(before.unwrap_or(&empty)).cloned().collect();
            (before.is_none() || !new.is_empty()).then(|| (module.clone(), new))
        })
        .collect()
}

fn summary(d: &Difference, old: &Model, new: &Model) -> String {
    let mut parts = Vec::new();
    let mut count = |n: usize, sign: &str, one: &str, many: &str| {
        if n > 0 {
            parts.push(format!("{sign}{n} {}", if n == 1 { one } else { many }));
        }
    };
    count(d.added.tables.len(), "+", "table", "tables");
    count(d.added.documents.len(), "+", "document", "documents");
    count(d.removed.documents.len(), "-", "document", "documents");
    count(d.changed.documents.len(), "~", "document changed", "documents changed");
    count(d.removed.tables.len(), "-", "table", "tables");
    count(d.added.columns.values().map(Vec::len).sum(), "+", "column", "columns");
    count(d.removed.columns.values().map(Vec::len).sum(), "-", "column", "columns");
    count(d.changed.renamed_columns.len(), "", "column renamed", "columns renamed");
    count(d.added.enums.len(), "+", "enum", "enums");
    count(d.removed.enums.len(), "-", "enum", "enums");
    count(d.added.enum_values.values().map(Vec::len).sum(), "+", "enum value", "enum values");
    count(d.removed.enum_values.values().map(Vec::len).sum(), "-", "enum value", "enum values");
    count(d.added.routes.len(), "+", "route", "routes");
    count(d.removed.routes.len(), "-", "route", "routes");
    count(d.added.pages.len(), "+", "page", "pages");
    count(d.removed.pages.len(), "-", "page", "pages");
    count(d.added.navigation.len(), "+", "link", "links");
    count(d.removed.navigation.len(), "-", "link", "links");
    let added = d.added.modules.keys().filter(|m| !old.modules.contains_key(*m)).count();
    let removed = d.removed.modules.keys().filter(|m| !new.modules.contains_key(*m)).count();
    let changed = new.modules.iter().filter(|(m, deps)| old.modules.get(*m).is_some_and(|prev| prev != *deps)).count();
    count(added, "+", "module", "modules");
    count(removed, "-", "module", "modules");
    count(changed, "~", "module dependency changed", "module dependencies changed");
    count(d.added.dependencies.len(), "+", "file dependency", "file dependencies");
    count(d.removed.dependencies.len(), "-", "file dependency", "file dependencies");
    for finding in &d.added.findings {
        parts.push(format!("new {}: {}", finding.kind, finding.subject));
    }
    if parts.is_empty() { "no structural change".to_string() } else { parts.join(", ") }
}

/// A readable report, one change per line.
pub fn text(d: &Difference) -> String {
    let mut out = String::new();
    let mut line = |s: String| {
        out.push_str(&s);
        out.push('\n');
    };
    for (sign, section) in [("+", &d.added), ("-", &d.removed)] {
        for id in &section.documents {
            line(format!("{sign} document {id}"));
        }
        for (table, columns) in &section.tables {
            line(format!("{sign} table {table} ({})", columns.join(", ")));
        }
        for (table, columns) in &section.columns {
            for column in columns {
                line(format!("{sign} column {table}.{column}"));
            }
        }
        for (name, values) in &section.enums {
            line(format!("{sign} enum {name} ({})", values.join(", ")));
        }
        for (name, values) in &section.enum_values {
            for value in values {
                line(format!("{sign} value {name}.{value}"));
            }
        }
        for relation in &section.relations {
            line(format!("{sign} relation {} → {}", relation.from, relation.to));
        }
        for route in &section.routes {
            line(format!("{sign} route {} → {} ({})", route.key(), route.handler, route.file));
        }
        for page in &section.pages {
            line(format!("{sign} page {} ({})", page.path, page.file));
        }
        for nav in &section.navigation {
            let scope = if nav.package.is_empty() { String::new() } else { format!(" ({})", nav.package) };
            line(format!("{sign} link {} → {}{scope}", nav.from, nav.to));
        }
        for (from, to, kind) in &section.dependencies {
            line(format!("{sign} {kind:?} {from} → {to}"));
        }
        for (module, dependencies) in &section.modules {
            if dependencies.is_empty() {
                line(format!("{sign} module {module}"));
            }
            for dependency in dependencies {
                line(format!("{sign} dependency {module} → {dependency}"));
            }
        }
        for finding in &section.findings {
            line(format!("{sign} {} [{}] {}: {}", finding.kind, finding.severity, finding.subject, finding.detail));
        }
    }
    for id in &d.changed.documents {
        line(format!("~ document {id}"));
    }
    for rename in &d.changed.renamed_columns {
        line(format!("~ column {}.{} → {} ({})", rename.table, rename.from, rename.to, rename.evidence));
    }
    for (column, before, after) in &d.changed.column_types {
        line(format!("~ column {column}: {before} → {after}"));
    }
    for (route, before, after) in &d.changed.handlers {
        line(format!("~ route {route}: {before} → {after}"));
    }
    line(format!("Summary: {}", d.summary));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(enums: &[(&str, &[&str])]) -> Model {
        let mut model = Model::default();
        for (name, values) in enums {
            model.enums.insert((*name).to_string(), values.iter().map(|v| (*v).to_string()).collect());
        }
        model
    }

    fn values(section: &Section) -> Vec<(String, Vec<String>)> {
        section.enum_values.iter().map(|(name, values)| (name.clone(), values.clone())).collect()
    }

    fn of(name: &str, members: &[&str]) -> Vec<(String, Vec<String>)> {
        vec![(name.to_string(), members.iter().map(|m| (*m).to_string()).collect())]
    }

    #[test]
    fn reports_a_value_added_to_an_existing_enum() {
        let d = compare(
            &model(&[("OrderStatus", &["PENDING", "PAID"])]),
            &model(&[("OrderStatus", &["PENDING", "PAID", "REFUNDED"])]),
        );
        assert_eq!(values(&d.added), of("OrderStatus", &["REFUNDED"]));
        assert!(d.removed.enum_values.is_empty());
        assert!(d.added.enums.is_empty());
        assert_eq!(d.summary, "+1 enum value");
        assert!(text(&d).contains("+ value OrderStatus.REFUNDED\n"));
    }

    #[test]
    fn reports_a_value_removed_from_an_existing_enum() {
        let d = compare(
            &model(&[("OrderStatus", &["PENDING", "PAID", "VOID"])]),
            &model(&[("OrderStatus", &["PENDING", "PAID"])]),
        );
        assert_eq!(values(&d.removed), of("OrderStatus", &["VOID"]));
        assert!(d.added.enum_values.is_empty());
        assert_eq!(d.summary, "-1 enum value");
        assert!(text(&d).contains("- value OrderStatus.VOID\n"));
    }

    #[test]
    fn a_replaced_value_is_one_addition_and_one_removal() {
        let d = compare(
            &model(&[("OrderStatus", &["PENDING", "PAID"])]),
            &model(&[("OrderStatus", &["PENDING", "SETTLED"])]),
        );
        assert_eq!(values(&d.added), of("OrderStatus", &["SETTLED"]));
        assert_eq!(values(&d.removed), of("OrderStatus", &["PAID"]));
        assert_eq!(d.summary, "+1 enum value, -1 enum value");
    }

    #[test]
    fn unchanged_or_reordered_values_stay_quiet() {
        let before = model(&[("OrderStatus", &["PENDING", "PAID"])]);
        for after in [model(&[("OrderStatus", &["PENDING", "PAID"])]), model(&[("OrderStatus", &["PAID", "PENDING"])])] {
            let d = compare(&before, &after);
            assert!(d.added.enum_values.is_empty() && d.removed.enum_values.is_empty());
            assert_eq!(d.summary, "no structural change");
            assert_eq!(text(&d), "Summary: no structural change\n");
        }
    }

    #[test]
    fn a_new_enum_is_one_event_without_its_values_counted_again() {
        let d = compare(&model(&[]), &model(&[("OrderStatus", &["PENDING", "PAID"])]));
        assert_eq!(d.added.enums.len(), 1);
        assert!(d.added.enum_values.is_empty());
        assert_eq!(d.summary, "+1 enum");
        assert_eq!(text(&d), "+ enum OrderStatus (PENDING, PAID)\nSummary: +1 enum\n");
    }

    #[test]
    fn values_are_sorted_and_serialized_as_enum_values() {
        let d = compare(
            &model(&[("Role", &["ADMIN"]), ("OrderStatus", &["PENDING"])]),
            &model(&[("Role", &["ADMIN", "OWNER", "GUEST"]), ("OrderStatus", &["PENDING", "PAID"])]),
        );
        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(
            json["added"],
            serde_json::json!({"enumValues": {"OrderStatus": ["PAID"], "Role": ["GUEST", "OWNER"]}})
        );
        assert_eq!(json["removed"], serde_json::json!({}));
        assert_eq!(d.summary, "+3 enum values");
    }
}
