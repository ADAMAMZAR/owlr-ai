//! Cassandra tables and user-defined types from `.cql` files. Roles, grants
//! and data in the same files are never kept.

use super::{
    model::{Column, Model, Table},
    orm::{self, Draft, Reference},
    scan::Project,
    sql::{self, Cursor, Token},
};

/// Splits on commas outside parentheses and outside `map<text, int>`.
fn split(t: &[Token]) -> Vec<&[Token]> {
    let mut parts = Vec::new();
    let (mut depth, mut start) = (0i32, 0);
    for (i, token) in t.iter().enumerate() {
        if ["(", "<"].iter().any(|p| token.is_punct(p)) {
            depth += 1;
        } else if [")", ">"].iter().any(|p| token.is_punct(p)) {
            depth -= 1;
        } else if token.is_punct(",") && depth == 0 {
            parts.push(&t[start..i]);
            start = i + 1;
        }
    }
    parts.push(&t[start..]);
    parts.retain(|p| !p.is_empty());
    parts
}

fn ty(t: &[Token]) -> String {
    let end = t.iter().position(|t| t.is("PRIMARY") || t.is("STATIC")).unwrap_or(t.len());
    t[..end].iter().map(|t| if t.is_punct(",") { ", " } else { t.text.as_str() }).collect()
}

fn field(t: &[Token]) -> Option<Column> {
    let name = t.first().filter(|t| !t.is_punct(&t.text))?;
    Some(Column { name: name.text.clone(), ty: ty(&t[1..]), optional: true, line: name.line, object_id: false })
}

fn names(t: &[Token]) -> Vec<String> {
    t.iter().filter(|t| !t.is_punct(&t.text)).map(|t| t.text.clone()).collect()
}

fn create(file: &str, name: String, line: usize, body: &[Token], embedded: bool) -> Draft {
    let mut draft = Draft {
        name,
        table: Table {
            source: "cql".to_string(),
            store: Some("Cassandra".to_string()),
            file: file.to_string(),
            line,
            embedded,
            ..Table::default()
        },
        ..Draft::default()
    };
    for part in split(body) {
        if part[0].is("PRIMARY") {
            // `((partition, …), clustering, …)`. Without the inner group the
            // first column is the partition.
            let key = Cursor { t: part, i: 2 }.group();
            let groups = split(key);
            draft.table.partition = groups.first().map(|g| names(g)).unwrap_or_default();
            draft.table.primary = names(key);
            continue;
        }
        let Some(column) = field(part) else { continue };
        if part.windows(2).any(|w| w[0].is("PRIMARY") && w[1].is("KEY")) {
            draft.table.primary = vec![column.name.clone()];
            draft.table.partition.clone_from(&draft.table.primary);
        }
        draft.add(column);
    }
    let key = draft.table.primary.clone();
    for column in &mut draft.table.columns {
        column.optional = !embedded && !key.contains(&column.name);
    }
    draft
}

fn target<'a>(cursor: &mut Cursor, drafts: &'a mut [Draft]) -> Option<&'a mut Draft> {
    let name = cursor.name()?;
    drafts.iter_mut().find(|d| d.name == name)
}

fn read(file: &str, text: &str, drafts: &mut Vec<Draft>) {
    let clean: Vec<&str> = text.lines().map(|line| if line.trim_start().starts_with("//") { "" } else { line }).collect();
    for t in sql::tokenize(&clean.join("\n")).split(|t| t.is_punct(";")) {
        let mut cursor = Cursor { t, i: 0 };
        let line = t.first().map_or(0, |t| t.line);
        if cursor.eat("CREATE") {
            cursor.eat("CUSTOM");
            let table = cursor.eat("TABLE");
            if table || cursor.eat("TYPE") {
                cursor.eat_all(&["IF", "NOT", "EXISTS"]);
                let Some(name) = cursor.name().filter(|_| cursor.peek_punct("(")) else { continue };
                // The same schema is often repeated with other options.
                if !drafts.iter().any(|d| d.name == name) {
                    drafts.push(create(file, name, line, cursor.group(), !table));
                }
            } else if cursor.eat("INDEX") {
                let Some(on) = t.iter().position(|t| t.is("ON")) else { continue };
                cursor.i = on + 1;
                let Some(draft) = target(&mut cursor, drafts) else { continue };
                // `KEYS(tags)` indexes the column as well.
                draft.index(names(cursor.group()).pop().into_iter().collect(), false);
            }
        } else if cursor.eat("ALTER") && cursor.eat("TABLE") {
            let Some(draft) = target(&mut cursor, drafts) else { continue };
            if cursor.eat("ADD") {
                let body = if cursor.peek_punct("(") { cursor.group() } else { &t[cursor.i..] };
                split(body).into_iter().filter_map(field).for_each(|column| draft.add(column));
            } else if cursor.eat("DROP") {
                let gone = names(&t[cursor.i..]);
                draft.table.columns.retain(|c| !gone.contains(&c.name));
            }
        } else if cursor.eat("DROP") && cursor.eat("TABLE") {
            cursor.eat_all(&["IF", "EXISTS"]);
            if let Some(name) = cursor.name() {
                drafts.retain(|d| d.name != name);
            }
        }
    }
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    let mut drafts = Vec::new();
    // Two services can keep a keyspace each.
    let mut owners: Vec<(&str, Vec<Draft>)> = Vec::new();
    for (file, text) in project.texts.iter().filter(|(f, _)| f.ends_with(".cql")) {
        let owner = project.owner(file);
        let at = owners.iter().position(|(o, _)| *o == owner).unwrap_or_else(|| {
            owners.push((owner, Vec::new()));
            owners.len() - 1
        });
        read(file, text, &mut owners[at].1);
    }
    for (_, mut part) in owners {
        link(&mut part);
        let base = drafts.len();
        for draft in &mut part {
            for link in &mut draft.links {
                link.to += base;
            }
        }
        drafts.append(&mut part);
    }
    // The application's models describe the same tables with better types.
    let known = |name: &str| {
        model.tables.iter().any(|(id, t)| t.store.as_deref() == Some("Cassandra") && t.stored_as.as_deref().unwrap_or(id).eq_ignore_ascii_case(name))
    };
    for draft in &mut drafts {
        draft.skip = known(&draft.name);
    }
    orm::commit(drafts, model);
}

/// Columns that store a user-defined type.
fn link(drafts: &mut [Draft]) {
    let types: Vec<(String, usize)> = drafts.iter().enumerate().filter(|(_, d)| d.table.embedded).map(|(i, d)| (d.name.clone(), i)).collect();
    for draft in drafts {
        for column in &draft.table.columns {
            let words: Vec<&str> = column.ty.split(|c: char| !c.is_alphanumeric() && c != '_').collect();
            if let Some((_, to)) = types.iter().find(|(name, _)| words.contains(&name.as_str())) {
                let list = words.iter().any(|w| matches!(w.to_ascii_lowercase().as_str(), "list" | "set" | "map"));
                draft.links.push(Reference::embedded(&column.name, *to, list, column.optional));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{links, model, rows};

    #[test]
    fn reads_tables_types_and_keys() {
        let text = r#"
// keyspace setup
CREATE ROLE app WITH PASSWORD = 'secret-value' AND LOGIN = true;
CREATE TYPE IF NOT EXISTS shop.address (street text, city text);
/* readings
   by day */
CREATE TABLE IF NOT EXISTS shop.readings (
    sensor uuid,
    day date,
    at timestamp,
    tags map<text, frozen<list<int>>>, -- extra
    place frozen<address>,
    PRIMARY KEY ((sensor, day), at)
) WITH CLUSTERING ORDER BY (at DESC) AND comment = 'x';
CREATE CUSTOM INDEX IF NOT EXISTS ON shop.readings (KEYS(tags)) USING 'SASIIndex';
ALTER TABLE shop.readings ADD value double;
CREATE TABLE shop.sensors (id uuid PRIMARY KEY, name text STATIC);
"#;
        let model = model(&[("db/schema.cql", text), ("db/schema_again.cql", text)]);
        assert_eq!(model.tables.keys().collect::<Vec<_>>(), ["address", "readings", "sensors"]);
        let table = &model.tables["readings"];
        assert_eq!((table.store.as_deref(), table.line), (Some("Cassandra"), 7));
        assert_eq!((table.partition.len(), table.primary.len(), table.columns[0].line), (2, 3, 8));
        assert_eq!(table.indexes, [["tags"]]);
        assert_eq!(
            rows(&model, "readings"),
            ["sensor uuid", "day date", "at timestamp", "tags map<text, frozen<list<int>>>?", "place frozen<address>?", "value double?"]
        );
        assert_eq!(links(&model), ["readings.place 1:1 address embedded"]);
        assert!(!serde_json::to_string(&model).unwrap().contains("secret-value"));
    }
}
