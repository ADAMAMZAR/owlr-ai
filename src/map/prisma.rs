//! Tables, composite types, enums and relations declared in Prisma schemas.
//! A schema can span several files: names resolve across all of them.

use super::data_links::{Evidence, Kind, Link};
use super::model::{Column, Relation, Table};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub struct Schema {
    pub tables: BTreeMap<String, Table>,
    pub enums: BTreeMap<String, Vec<String>>,
    pub relations: Vec<Relation>,
    pub links: Vec<Link>,
}

struct Block<'a> {
    file: &'a str,
    line: usize,
    kind: String,
    name: String,
    lines: Vec<(usize, String)>,
}

/// One side of a relation: a field whose type is another model.
struct Side {
    model: String,
    target: String,
    name: Option<String>,
    list: bool,
    optional: bool,
    fields: Vec<String>,
    references: Vec<String>,
    on_delete: Option<String>,
}

pub fn parse<'a>(files: impl Iterator<Item = (&'a str, &'a str)>) -> Schema {
    let files: Vec<_> = files.map(|(file, text)| (file, blocks(file, text))).collect();
    // The folder with the datasource owns every schema file below it. Two
    // services in one repository keep their models apart.
    let roots: BTreeSet<&str> = files
        .iter()
        .filter(|(_, blocks)| blocks.iter().any(|b| b.kind == "datasource"))
        .map(|(file, _)| folder(file))
        .collect();
    let mut groups: BTreeMap<&str, Vec<Block>> = BTreeMap::new();
    for (file, blocks) in files {
        let root = super::classify::ancestors(file).chain([""]).find(|dir| roots.contains(dir)).unwrap_or(folder(file));
        groups.entry(root).or_default().extend(blocks);
    }
    let mut schema = Schema::default();
    for (root, blocks) in groups {
        group(root, &blocks, &mut schema);
    }
    schema.relations.sort();
    schema.relations.dedup();
    schema
}

fn folder(file: &str) -> &str {
    file.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn group(root: &str, blocks: &[Block], schema: &mut Schema) {
    let store = blocks.iter().filter(|b| b.kind == "datasource").find_map(provider);
    // Keep a model of a second schema instead of overwriting its namesake.
    let names: BTreeMap<&str, (String, bool)> = blocks
        .iter()
        .filter(|b| matches!(b.kind.as_str(), "model" | "view" | "type"))
        .map(|b| {
            let name = if schema.tables.contains_key(&b.name) { format!("{} ({root})", b.name) } else { b.name.clone() };
            (b.name.as_str(), (name, b.kind == "type"))
        })
        .collect();
    let mut sides = Vec::new();
    for block in blocks {
        if block.kind == "enum" {
            let values = block
                .lines
                .iter()
                .filter(|(_, line)| !line.starts_with("@@"))
                .filter_map(|(_, line)| line.split_whitespace().next())
                .map(str::to_string)
                .collect();
            schema.enums.insert(block.name.clone(), values);
        }
        let Some((id, embedded)) = names.get(block.name.as_str()).filter(|_| block.kind != "enum" && block.kind != "datasource") else {
            continue;
        };
        let mut table = Table {
            source: "prisma".to_string(),
            file: block.file.to_string(),
            line: block.line,
            store: store.map(str::to_string),
            embedded: *embedded,
            ..Table::default()
        };
        for (number, line) in &block.lines {
            if line.starts_with("@@") {
                attribute(line, &mut table);
                continue;
            }
            let Some((name, rest)) = line.split_once(char::is_whitespace) else { continue };
            let rest = rest.trim_start();
            let (ty, attributes) = rest.split_once(char::is_whitespace).unwrap_or((rest, ""));
            let base = ty.trim_end_matches('?').trim_end_matches("[]");
            let target = names.get(base);
            if let Some((target, false)) = target {
                sides.push(side(id, target, ty, attributes));
                continue;
            }
            if has(attributes, "@id") {
                table.primary = vec![name.to_string()];
            } else if has(attributes, "@unique") {
                table.unique.push(vec![name.to_string()]);
            }
            table.columns.push(Column {
                name: name.to_string(),
                ty: if base.starts_with("Unsupported(") { "Unsupported".to_string() } else { ty.trim_end_matches('?').to_string() },
                optional: ty.ends_with('?'),
                line: *number,
                object_id: has(attributes, "@db.ObjectId"),
            });
            if let Some((target, true)) = target {
                schema.links.push(Link {
                    from: id.clone(),
                    fields: vec![name.to_string()],
                    to: target.clone(),
                    references: Vec::new(),
                    kind: Kind::Embedded,
                    cardinality: if ty.ends_with("[]") { "1:N" } else { "1:1" }.to_string(),
                    optional: ty.ends_with('?'),
                    evidence: Evidence::Declared,
                });
            }
        }
        schema.tables.insert(id.clone(), table);
    }
    relate(&sides, schema);
}

/// Both models declare a relation. Emit it once, from the side with the key.
fn relate(sides: &[Side], schema: &mut Schema) {
    let mut pairs: BTreeMap<(&str, &str, Option<&str>), Vec<&Side>> = BTreeMap::new();
    for side in sides {
        let (a, b) = (side.model.as_str().min(&side.target), side.model.as_str().max(&side.target));
        pairs.entry((a, b, side.name.as_deref())).or_default().push(side);
        for (field, reference) in side.fields.iter().zip(&side.references) {
            schema.relations.push(Relation {
                from: format!("{}.{field}", side.model),
                to: format!("{}.{reference}", side.target),
                on_delete: side.on_delete.clone(),
            });
        }
    }
    for sides in pairs.values() {
        let link = |side: &Side, cardinality: &str| Link {
            from: side.model.clone(),
            fields: side.fields.clone(),
            to: side.target.clone(),
            references: side.references.clone(),
            kind: Kind::Reference,
            cardinality: cardinality.to_string(),
            optional: side.optional,
            evidence: Evidence::Declared,
        };
        if sides.iter().all(|s| s.list) {
            // MongoDB keeps a list of keys on both documents, SQL an implicit
            // join table. Either way it is a single many-to-many relation.
            let first = sides.iter().find(|s| !s.fields.is_empty()).or(sides.first());
            schema.links.extend(first.map(|side| link(side, "N:N")));
            continue;
        }
        for side in sides.iter().filter(|s| !s.fields.is_empty()) {
            let unique = schema.tables.get(&side.model).is_some_and(|t| t.is_unique(&side.fields));
            let single = sides.iter().any(|s| s.fields.is_empty() && !s.list);
            schema.links.push(link(side, if unique || single { "1:1" } else { "N:1" }));
        }
    }
}

fn provider(block: &Block) -> Option<&'static str> {
    let value = block.lines.iter().find_map(|(_, line)| line.strip_prefix("provider")?.trim_start().strip_prefix('='))?;
    Some(match value.trim().trim_matches('"') {
        "mongodb" => "MongoDB",
        "postgresql" | "postgres" => "PostgreSQL",
        "mysql" => "MySQL",
        "sqlite" => "SQLite",
        "sqlserver" => "SQL Server",
        "cockroachdb" => "CockroachDB",
        _ => return None,
    })
}

/// Whether `attributes` contains exactly this attribute, not a longer one.
fn has(attributes: &str, name: &str) -> bool {
    attributes.match_indices(name).any(|(at, _)| {
        !attributes[..at].ends_with('@')
            && !attributes[at + name.len()..].starts_with(|c: char| c.is_alphanumeric() || c == '_' || c == '.')
    })
}

fn attribute(line: &str, table: &mut Table) {
    let Some((name, rest)) = line.split_once('(') else { return };
    match name.trim_end() {
        "@@map" => table.stored_as = text(rest),
        // `[name(sort: Desc), email]` keeps only the field names.
        "@@id" => table.primary = columns(rest),
        "@@unique" => table.unique.push(columns(rest)),
        "@@index" => table.indexes.push(columns(rest)),
        _ => {}
    }
}

fn columns(arguments: &str) -> Vec<String> {
    let Some((_, rest)) = arguments.split_once('[') else { return Vec::new() };
    let mut names = vec![String::new()];
    let mut depth = 0;
    for c in rest.chars() {
        match c {
            ']' if depth == 0 => {
                names.retain(|name| !name.is_empty());
                return names;
            }
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => names.push(String::new()),
            _ if depth == 0 && !c.is_whitespace() => names.last_mut().unwrap().push(c),
            _ => {}
        }
    }
    // An unfinished list cannot establish a key or a relation.
    Vec::new()
}

fn text(arguments: &str) -> Option<String> {
    arguments.split('"').nth(1).map(str::to_string)
}

fn blocks<'a>(file: &'a str, source: &str) -> Vec<Block<'a>> {
    let mut blocks = Vec::new();
    let mut current: Option<Block> = None;
    for (index, raw) in source.lines().enumerate() {
        let line = code(raw).trim();
        if let Some(block) = current.as_mut() {
            if line == "}" {
                blocks.extend(current.take());
            } else if !line.is_empty() {
                block.lines.push((index + 1, line.to_string()));
            }
            continue;
        }
        let mut tokens = line.split_whitespace();
        if let (Some(kind @ ("model" | "enum" | "type" | "view" | "datasource")), Some(name)) = (tokens.next(), tokens.next())
            && line.ends_with('{')
        {
            current = Some(Block { file, line: index + 1, kind: kind.to_string(), name: name.to_string(), lines: Vec::new() });
        }
    }
    blocks
}

/// The line without its comment. A URL in a default value is not a comment.
fn code(line: &str) -> &str {
    let mut quoted = false;
    let mut previous = ' ';
    for (at, c) in line.char_indices() {
        match c {
            '"' if previous != '\\' => quoted = !quoted,
            '/' if !quoted && line[at..].starts_with("//") => return &line[..at],
            _ => {}
        }
        previous = c;
    }
    line
}

/// Emit only characters outside Prisma strings, respecting escaped quotes and slashes.
fn unquoted(source: &str) -> impl Iterator<Item = (usize, char)> {
    let mut quoted = false;
    let mut escaped = false;
    source.char_indices().filter_map(move |(at, c)| {
        if quoted {
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                quoted = false;
            }
            return None;
        }
        if c == '"' {
            quoted = true;
            None
        } else {
            Some((at, c))
        }
    })
}

fn relation_arguments(attributes: &str) -> impl Iterator<Item = &str> {
    let arguments = unquoted(attributes)
        .find_map(|(at, c)| if c == '@' { attributes[at..].strip_prefix("@relation(") } else { None })
        .unwrap_or("");
    let mut start = 0;
    let mut parens: usize = 0;
    let mut lists: usize = 0;
    let mut ended = false;
    unquoted(arguments).filter_map(move |(at, c)| {
        if ended {
            return None;
        }
        match c {
            '(' => parens += 1,
            ')' if parens == 0 => {
                ended = true;
                return (lists == 0).then(|| arguments[start..at].trim());
            }
            ')' => parens -= 1,
            '[' => lists += 1,
            ']' => lists = lists.saturating_sub(1),
            ',' if parens == 0 && lists == 0 => {
                let argument = arguments[start..at].trim();
                start = at + 1;
                return Some(argument);
            }
            _ => {}
        }
        None
    })
}

fn relation_name(value: &str) -> Option<&str> {
    let value = value.strip_prefix('"')?;
    let mut escaped = false;
    for (at, c) in value.char_indices() {
        if escaped {
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if c == '"' {
            return value[at + 1..].trim().is_empty().then_some(&value[..at]);
        }
    }
    None
}

/// Only the side that holds the foreign key has fields.
fn side(model: &str, target: &str, ty: &str, attributes: &str) -> Side {
    let mut side = Side {
        model: model.to_string(),
        target: target.to_string(),
        name: None,
        list: ty.ends_with("[]"),
        optional: ty.ends_with('?'),
        fields: Vec::new(),
        references: Vec::new(),
        on_delete: None,
    };
    for argument in relation_arguments(attributes) {
        if let Some(name) = relation_name(argument) {
            side.name = Some(name.to_string());
            continue;
        }
        let Some((key, value)) = argument.split_once(':') else { continue };
        let value = value.trim();
        match key.trim() {
            "name" => side.name = relation_name(value).map(str::to_string),
            "fields" if value.starts_with('[') => side.fields = columns(value),
            "references" if value.starts_with('[') => side.references = columns(value),
            "onDelete" if !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric()) => {
                side.on_delete = Some(value.to_string());
            }
            _ => {}
        }
    }
    side
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCHEMA: &str = r#"
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL") // postgres://
}

/// A buyer.
model User {
  id    Int     @id @default(autoincrement())
  name  String?
  tags  String[]
  role  Role    @default(CUSTOMER)
  site  String  @default("https://example.com") @unique
  cart  Cart?
}

enum Role {
  CUSTOMER
  ADMIN
}

model Cart {
  id     Int  @id
  userId Int  @unique
  user   User @relation(fields: [userId], references: [id], onDelete: Cascade)
  @@index([userId])
}
"#;

    fn one(text: &str) -> Schema {
        parse([("schema.prisma", text)].into_iter())
    }

    fn links(schema: &Schema) -> Vec<String> {
        let mut links: Vec<_> =
            schema.links.iter().map(|l| format!("{}.{} {} {}", l.from, l.fields.join("+"), l.cardinality, l.to)).collect();
        links.sort();
        links
    }

    #[test]
    fn quoted_relation_names_do_not_supply_named_arguments() {
        let schema = one(r#"
model User {
  id Int @id
  written Post[] @relation("references: legacy")
  editing Post[] @relation("onDelete: NoAction [archived]")
}
model Post {
  id Int @id
  userId Int
  editorId Int
  user User @relation("references: legacy", fields: [userId], references: [id])
  editor User @relation("onDelete: NoAction [archived]", fields: [editorId], references: [id], onDelete: Restrict)
}
"#);
        assert_eq!(
            schema.relations,
            [
                Relation { from: "Post.editorId".into(), to: "User.id".into(), on_delete: Some("Restrict".into()) },
                Relation { from: "Post.userId".into(), to: "User.id".into(), on_delete: None },
            ]
        );
        let editor = side(
            "Post", "User", "User",
            r#"@relation("onDelete: NoAction [archived]", fields: [editorId], references: [id], onDelete: Restrict)"#,
        );
        assert_eq!(editor.name.as_deref(), Some("onDelete: NoAction [archived]"));
    }

    #[test]
    fn relation_ends_before_other_attributes_and_preserves_escaped_quotes() {
        let attributes = r#"@relation(name: "said \"hi\" [old]", fields: [a], references: [b]) @map("onDelete: Cascade")"#;
        let relation = side("A", "B", "B", attributes);
        assert_eq!(relation.name.as_deref(), Some(r#"said \"hi\" [old]"#));
        assert_eq!(relation.references, ["b"]);
        assert_eq!(relation.on_delete, None);
    }

    #[test]
    fn reads_columns_enums_and_relations() {
        let schema = one(SCHEMA);
        assert_eq!(schema.tables["User"].file, "schema.prisma");
        assert_eq!(schema.tables["User"].line, 8);
        assert_eq!(schema.tables["User"].store.as_deref(), Some("PostgreSQL"));
        let user: Vec<_> = schema.tables["User"].columns.iter().map(|c| (c.name.as_str(), c.ty.as_str(), c.optional)).collect();
        assert_eq!(
            user,
            [("id", "Int", false), ("name", "String", true), ("tags", "String[]", false), ("role", "Role", false), ("site", "String", false)]
        );
        assert_eq!(schema.tables["User"].unique, [["site"]]);
        assert_eq!(schema.enums["Role"], ["CUSTOMER", "ADMIN"]);
        assert_eq!(
            schema.relations,
            [Relation { from: "Cart.userId".into(), to: "User.id".into(), on_delete: Some("Cascade".into()) }]
        );
        assert_eq!(schema.tables["Cart"].columns.len(), 2);
        assert_eq!(links(&schema), ["Cart.userId 1:1 User"]);
    }

    #[test]
    fn a_schema_split_into_files_is_one_database() {
        let files = [
            ("prisma/schema/base.prisma", "datasource db {\n  provider = \"mongodb\"\n}\n"),
            (
                "prisma/schema/company.prisma",
                r#"type Hours {
  open String
}
model Company {
  id       String @id @map("_id") @db.ObjectId
  agencies Agency[] @relation("CompanyToAgency")
  hours    Hours[]
  @@map("companies")
}
model Agency {
  id         String  @id @map("_id") @db.ObjectId
  company_id String  @db.ObjectId
  company    Company @relation("CompanyToAgency", fields: [company_id], references: [id])
  members    User[]
}
"#,
            ),
            (
                "prisma/schema/people/user.prisma",
                r#"model User {
  id        String @id @map("_id") @db.ObjectId
  agency_id String? @db.ObjectId
  agency    Agency? @relation(fields: [agency_id], references: [id])
  read_ids  String[] @db.ObjectId
  read      Notice[] @relation("Readers", fields: [read_ids], references: [id])
}
model Notice {
  id       String @id @map("_id") @db.ObjectId
  user_ids String[] @db.ObjectId
  users    User[] @relation("Readers", fields: [user_ids], references: [id])
}
"#,
            ),
        ];
        let schema = parse(files.into_iter());
        assert!(schema.tables.values().all(|t| t.store.as_deref() == Some("MongoDB")));
        assert!(schema.tables["Hours"].embedded);
        assert_eq!(schema.tables["Company"].stored_as.as_deref(), Some("companies"));
        // A relation field is never a column, wherever the model is declared.
        let columns: Vec<_> = schema.tables["User"].columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(columns, ["id", "agency_id", "read_ids"]);
        assert_eq!(
            links(&schema),
            ["Agency.company_id N:1 Company", "Company.hours 1:N Hours", "User.agency_id N:1 Agency", "User.read_ids N:N Notice"]
        );
    }

    #[test]
    fn implicit_lists_and_self_relations_appear_once() {
        let schema = one(r#"
model Post {
  id       Int   @id
  tags     Tag[]
  parentId Int?
  parent   Post?  @relation("Replies", fields: [parentId], references: [id])
  replies  Post[] @relation("Replies")
}
model Tag {
  id    Int    @id
  posts Post[]
}
"#);
        assert_eq!(links(&schema), ["Post. N:N Tag", "Post.parentId N:1 Post"]);
    }

    #[test]
    fn separate_services_keep_models_with_the_same_name() {
        let text = |provider: &str| format!("datasource db {{\n  provider = \"{provider}\"\n}}\nmodel User {{\n  id Int @id\n}}\n");
        let (a, b) = (text("mysql"), text("mongodb"));
        let schema = parse([("a/prisma/schema.prisma", a.as_str()), ("b/prisma/schema.prisma", b.as_str())].into_iter());
        assert_eq!(schema.tables["User"].store.as_deref(), Some("MySQL"));
        assert_eq!(schema.tables["User (b/prisma)"].store.as_deref(), Some("MongoDB"));
    }

    #[test]
    fn does_not_panic_when_closing_bracket_precedes_opening_bracket() {
        let schema = one(r#"
model User {
  id Int @id
}
model Post {
  id     Int  @id
  userId Int
  user   User @relation("fields: legacy]", fields: [userId], references: [id])
}
"#);
        assert_eq!(schema.tables["Post"].columns.len(), 2);
        assert_eq!(
            schema.relations,
            [Relation { from: "Post.userId".into(), to: "User.id".into(), on_delete: None }]
        );
        assert_eq!(links(&schema), ["Post.userId N:1 User"]);
        assert!(side("Post", "User", "User", r#"@relation("fields: legacy]", fields: [userId)"#).fields.is_empty());
    }
}
