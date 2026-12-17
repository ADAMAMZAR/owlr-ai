//! Python classes mapped to tables: SQLAlchemy (also through Flask-SQLAlchemy
//! and SQLModel) and the cqlengine models of the Cassandra driver.

use super::{
    data_links::{self, Kind},
    model::{Column, Model, Table},
    native::{ident, quoted},
    orm::{self, Draft, Reference},
    python::{Unit, argument, assignment, attr, children, members, text},
    scan::Project,
};
use std::collections::{BTreeMap, BTreeSet};
use tree_sitter::Node;

/// What one class or `Table(…)` says, before names are resolved.
#[derive(Default, Clone)]
pub(super) struct Declaration {
    name: String,
    line: usize,
    bases: Vec<String>,
    stored_as: Option<String>,
    /// A `Table(…)` of its own, without a class.
    plain: bool,
    cassandra: bool,
    sqlmodel: bool,
    columns: Vec<Field>,
    /// Bare annotations. They are columns in SQLModel only.
    typed: Vec<Field>,
    relationships: Vec<Relationship>,
    keys: Vec<Foreign>,
    primary: Vec<String>,
    unique: Vec<Vec<String>>,
    indexes: Vec<Vec<String>>,
    /// Members, when the class is an `Enum`.
    values: Vec<String>,
}

#[derive(Default, Clone)]
struct Field {
    column: Column,
    stored_as: Option<String>,
    primary: bool,
    partition: bool,
    unique: bool,
    index: bool,
}

#[derive(Clone)]
struct Foreign {
    fields: Vec<String>,
    /// `users.id`, or `User.id` when a class attribute is used.
    to: Vec<String>,
    on_delete: Option<String>,
}

#[derive(Clone)]
struct Relationship {
    target: String,
    single: bool,
    /// The association table of a many-to-many relation.
    secondary: Option<String>,
}

fn line(n: Node) -> usize {
    n.start_position().row + 1
}

/// The last part of the function a call names.
fn called<'a>(s: &'a str, n: Node) -> Option<&'a str> {
    (n.kind() == "call").then(|| attr(s, n, "function")).flatten()?.rsplit('.').next()
}

fn positional<'t>(call: Node<'t>) -> Vec<Node<'t>> {
    call.child_by_field_name("arguments").into_iter().flat_map(children).filter(|n| n.kind() != "keyword_argument").collect()
}

fn string<'a>(s: &'a str, n: Node) -> Option<&'a str> {
    (n.kind() == "string").then(|| quoted(text(s, n))).flatten().filter(|v| v.len() <= 128)
}

fn flag(s: &str, call: Node, key: &str) -> Option<bool> {
    match argument(s, call, key).map(|v| text(s, v)) {
        Some("True") => Some(true),
        Some("False") => Some(false),
        _ => None,
    }
}

/// `Optional[int]` and `int | None` as `int`, and whether None was there.
fn annotation(raw: &str) -> (String, bool) {
    let bare: String = raw.chars().filter(|c| !matches!(c, '\'' | '"' | '\n' | '\r')).collect();
    let bare = bare.split_whitespace().collect::<Vec<_>>().join(" ");
    let strip = |text: &str, outer: &str| {
        let at = text.find(outer).filter(|&at| text[..at].chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | '.')))?;
        Some(text[at + outer.len()..].strip_suffix(']')?.trim().to_string())
    };
    let mut ty = strip(&bare, "Mapped[").unwrap_or(bare);
    let mut optional = false;
    if let Some(inner) = strip(&ty, "Optional[") {
        (ty, optional) = (inner, true);
    }
    for none in [" | None", "None | "] {
        if ty.contains(none) {
            (ty, optional) = (ty.replace(none, ""), true);
        }
    }
    (ty, optional)
}

/// A column type without the module it comes from or its options.
fn sql_type(s: &str, n: Node) -> String {
    let raw = text(s, n);
    let (path, arguments) = raw.split_once('(').unwrap_or((raw, ""));
    let name = path.trim().rsplit('.').next().unwrap_or(path);
    if !ident(name) {
        return "dynamic".to_string();
    }
    let arguments = arguments.trim_end_matches(')');
    if matches!(name, "Enum" | "ARRAY" | "List" | "Set" | "Map")
        && let Some(inner) = positional(n).first().filter(|inner| inner.kind() != "string")
    {
        let inner = sql_type(s, *inner);
        return if name == "Enum" { inner } else { format!("{name}[{inner}]") };
    }
    let size = !arguments.is_empty() && arguments.len() <= 12 && arguments.bytes().all(|c| c.is_ascii_digit() || matches!(c, b',' | b' '));
    if size { format!("{name}({arguments})") } else { name.to_string() }
}

/// `ForeignKey("users.id")`, also as `db.ForeignKey(User.id)`.
fn foreign(s: &str, call: Node) -> Option<(String, Option<String>)> {
    let target = *positional(call).first()?;
    let to = string(s, target).map(str::to_string).or_else(|| {
        let path = text(s, target);
        path.split('.').all(ident).then(|| path.replace(".c.", "."))
    })?;
    Some((to, argument(s, call, "ondelete").and_then(|v| orm::on_delete(string(s, v)?))))
}

/// Reads `Column(…)`, `mapped_column(…)` or `Field(…)`.
fn column(s: &str, call: Node, field: &mut Field, keys: &mut Vec<Foreign>) {
    let name = field.column.name.clone();
    let mut key = |target: String, on_delete| keys.push(Foreign { fields: vec![name.clone()], to: vec![target], on_delete });
    for (i, n) in positional(call).into_iter().enumerate() {
        if let Some(stored) = string(s, n).filter(|_| i == 0) {
            field.stored_as = Some(stored.to_string());
        } else if called(s, n) == Some("ForeignKey") {
            if let Some((to, on_delete)) = foreign(s, n) {
                key(to, on_delete);
            }
        } else if matches!(n.kind(), "identifier" | "attribute" | "call") && !matches!(called(s, n), Some("Identity" | "Sequence" | "Computed")) {
            field.column.ty = sql_type(s, n);
        }
    }
    if let Some(ty) = argument(s, call, "type_") {
        field.column.ty = sql_type(s, ty);
    }
    // SQLModel
    if let Some(to) = argument(s, call, "foreign_key").and_then(|v| string(s, v)) {
        key(to.to_string(), argument(s, call, "ondelete").and_then(|v| orm::on_delete(string(s, v)?)));
    }
    field.primary |= flag(s, call, "primary_key") == Some(true);
    field.unique |= flag(s, call, "unique") == Some(true);
    field.index |= flag(s, call, "index") == Some(true);
    if let Some(nullable) = flag(s, call, "nullable") {
        field.column.optional = nullable;
    }
    field.column.optional &= !field.primary;
}

/// `UniqueConstraint("a", "b")` and the other entries of `__table_args__`.
fn constraint(s: &str, n: Node, out: &mut Declaration) {
    let names = |skip: usize| -> Vec<String> {
        positional(n)
            .into_iter()
            .skip(skip)
            .filter_map(|a| string(s, a).map(str::to_string).or_else(|| ident(text(s, a)).then(|| text(s, a).to_string())))
            .collect()
    };
    let list = |n: Option<&Node>| n.map(|n| children(*n).filter_map(|v| string(s, v)).map(str::to_string).collect::<Vec<_>>()).unwrap_or_default();
    match called(s, n) {
        Some("UniqueConstraint") => out.unique.push(names(0)),
        Some("PrimaryKeyConstraint") => out.primary = names(0),
        Some("Index") if flag(s, n, "unique") == Some(true) && argument(s, n, "postgresql_where").is_none() => out.unique.push(names(1)),
        Some("Index") => out.indexes.push(names(1)),
        Some("ForeignKeyConstraint") => {
            let arguments = positional(n);
            let (fields, to) = (list(arguments.first()), list(arguments.get(1)));
            if !fields.is_empty() && fields.len() == to.len() {
                out.keys.push(Foreign { fields, to, on_delete: argument(s, n, "ondelete").and_then(|v| orm::on_delete(string(s, v)?)) });
            }
        }
        _ => {}
    }
}

fn relationship(s: &str, call: Node, annotated: Option<&str>) -> Option<Relationship> {
    let declared = annotated.map(|raw| annotation(raw).0);
    let list = declared.as_ref().is_some_and(|ty| ty.contains('['));
    let target = positional(call)
        .first()
        .and_then(|n| string(s, *n).map(str::to_string).or_else(|| Some(text(s, *n).to_string()).filter(|t| t.split('.').all(ident))))
        .or_else(|| {
            let ty = declared.as_deref()?;
            let inner = ty.split_once('[').map_or(ty, |(_, inner)| inner.trim_end_matches(']'));
            Some(inner.to_string()).filter(|t| t.split('.').all(ident))
        })?;
    Some(Relationship {
        target: target.rsplit('.').next()?.to_string(),
        single: flag(s, call, "uselist") == Some(false) || (declared.is_some() && !list),
        secondary: argument(s, call, "secondary")
            .map(|n| string(s, n).unwrap_or_else(|| text(s, n)).rsplit('.').next().unwrap_or_default().to_string()),
    })
}

impl Unit {
    /// `tags = Table("tags", metadata, Column(…))`
    pub(super) fn sql_table(&mut self, s: &str, a: Node) -> Option<()> {
        let call = a.child_by_field_name("right").filter(|n| called(s, *n) == Some("Table"))?;
        let arguments = positional(call);
        let stored = string(s, *arguments.first()?)?;
        let mut out = Declaration {
            name: attr(s, a, "left").filter(|n| ident(n))?.to_string(),
            stored_as: Some(stored.to_string()),
            plain: true,
            line: line(a),
            ..Declaration::default()
        };
        for n in arguments.into_iter().skip(1) {
            if called(s, n) != Some("Column") {
                constraint(s, n, &mut out);
                continue;
            }
            let Some(name) = positional(n).first().and_then(|n| string(s, *n)) else { continue };
            let mut field = Field { column: Column { name: name.to_string(), ty: "dynamic".into(), optional: true, line: line(n), object_id: false }, ..Field::default() };
            column(s, n, &mut field, &mut out.keys);
            field.stored_as = None;
            out.columns.push(field);
        }
        (!out.columns.is_empty()).then(|| self.tables.push(out))
    }

    /// Keeps a class that declares columns, or that others may inherit from.
    pub(super) fn sql_class(&mut self, s: &str, n: Node) -> Option<()> {
        let mut out = Declaration { name: attr(s, n, "name")?.to_string(), line: line(n), ..Declaration::default() };
        let mut table = false;
        for base in n.child_by_field_name("superclasses").into_iter().flat_map(children) {
            match base.kind() {
                "identifier" | "attribute" => out.bases.push(text(s, base).to_string()),
                "keyword_argument" => table |= attr(s, base, "name") == Some("table") && attr(s, base, "value") == Some("True"),
                _ => {}
            }
        }
        out.sqlmodel = table;
        let enumeration = out.bases.iter().any(|b| matches!(b.rsplit('.').next(), Some("Enum" | "StrEnum" | "IntEnum")));
        out.cassandra = out.bases.iter().any(|b| {
            let (head, rest) = b.split_once('.').unwrap_or((b, ""));
            self.imports.get(head).is_some_and(|(module, item)| module.starts_with("cassandra.cqlengine") && (item == "Model" || rest == "Model"))
        });
        for a in members(n).filter_map(assignment) {
            let Some(name) = attr(s, a, "left").filter(|n| ident(n)) else { continue };
            let right = a.child_by_field_name("right");
            let ty = a.child_by_field_name("type").map(|ty| text(s, ty));
            if enumeration {
                out.values.extend(right.and_then(|r| string(s, r)).map(str::to_string).or_else(|| right.map(|_| name.to_string())));
                continue;
            }
            match name {
                "__tablename__" | "__table_name__" => {
                    out.stored_as = right.and_then(|r| string(s, r)).map(str::to_string);
                    continue;
                }
                "__table_args__" => {
                    for entry in right.into_iter().flat_map(children) {
                        constraint(s, entry, &mut out);
                    }
                    continue;
                }
                "__abstract__" | "__keyspace__" => continue,
                _ => {}
            }
            let function = right.and_then(|r| called(s, r));
            let mut field = Field {
                column: Column { name: name.to_string(), ty: "dynamic".into(), optional: true, line: line(a), object_id: false },
                ..Field::default()
            };
            if let Some(raw) = ty {
                let (ty, optional) = annotation(raw);
                field.column.optional = optional;
                field.column.ty = if ty.len() <= 60 { ty } else { "dynamic".into() };
            }
            if out.cassandra && attr(s, right?, "function").is_some_and(|f| f.rsplit('.').nth(1) == Some("columns") || self.imports.get(f).is_some_and(|(m, _)| m.ends_with("columns"))) {
                let call = right?;
                let item = positional(call).first().filter(|n| n.kind() != "string").map(|n| sql_type(s, *n));
                field.column.ty = function?.to_string() + &item.map_or(String::new(), |item| format!("<{item}>"));
                field.partition = flag(s, call, "partition_key") == Some(true);
                field.primary = field.partition || flag(s, call, "primary_key") == Some(true);
                field.index = flag(s, call, "index") == Some(true);
                field.column.optional = !field.primary && flag(s, call, "required") != Some(true);
                field.stored_as = argument(s, call, "db_field").and_then(|v| string(s, v)).map(str::to_string);
                out.columns.push(field);
                continue;
            }
            match function {
                Some("Column" | "mapped_column") => {
                    column(s, right?, &mut field, &mut out.keys);
                    out.columns.push(field);
                }
                Some("relationship" | "Relationship") => out.relationships.extend(relationship(s, right?, ty)),
                Some("Field") if ty.is_some() => {
                    let inner = argument(s, right?, "sa_column").filter(|n| called(s, *n) == Some("Column"));
                    column(s, inner.unwrap_or(right?), &mut field, &mut out.keys);
                    out.typed.push(field);
                }
                _ if ty.is_some_and(|ty| ty.contains("Mapped[")) => out.columns.push(field),
                _ if ty.is_some_and(|ty| !ty.contains("ClassVar")) && !name.starts_with('_') => out.typed.push(field),
                _ => {}
            }
        }
        let useful = table || !out.typed.is_empty() && !out.bases.is_empty() || out.cassandra || out.stored_as.is_some() || !out.columns.is_empty() || !out.values.is_empty() || !out.relationships.is_empty();
        useful.then(|| self.tables.push(out))
    }
}

pub(super) fn scan(project: &Project, model: &mut Model, store: &dyn Fn(&str) -> Option<String>) {
    let mut all: BTreeMap<String, (&str, &Declaration)> = BTreeMap::new();
    for (file, unit) in &project.python {
        if project.roles.get(file) != Some(&super::classify::Role::Test) {
            all.extend(unit.tables.iter().map(|d| (format!("{file}#{}", d.name), (file.as_str(), d))));
        }
    }
    let resolve = |file: &str, name: &str| project.python.get(file)?.resolve(project, file, name).filter(|id| all.contains_key(id));
    // Closest base first.
    let family = |id: &str| {
        let mut found = vec![id.to_string()];
        let mut at = 0;
        while at < found.len() && found.len() < 32 {
            let (file, declaration) = all[&found[at]];
            for base in &declaration.bases {
                found.extend(resolve(file, base).filter(|base| !found.contains(base)));
            }
            at += 1;
        }
        found
    };
    let mut drafts: Vec<Draft> = Vec::new();
    let mut keys: Vec<(usize, Foreign)> = Vec::new();
    let mut relationships = Vec::new();
    let mut enums = BTreeMap::new();
    for (id, (file, declaration)) in &all {
        if !declaration.values.is_empty() {
            continue;
        }
        let family = family(id);
        // `class Admin(User)` without a table of its own adds to its parent's.
        let parent = family.iter().skip(1).any(|base| all[base].1.stored_as.is_some());
        let flask = declaration.bases.iter().any(|b| b.ends_with(".Model")) && !declaration.cassandra;
        let mapped = declaration.stored_as.is_some() || declaration.sqlmodel || declaration.cassandra;
        let has_key = family.iter().any(|base| all[base].1.columns.iter().any(|c| c.primary));
        if !mapped && (!flask || parent || !has_key) {
            continue;
        }
        let stored = declaration.stored_as.clone().or_else(|| {
            // The documented defaults of each library.
            Some(if declaration.sqlmodel { declaration.name.to_lowercase() } else { orm::snake(&declaration.name) })
        });
        let mut draft = Draft {
            name: if declaration.plain { stored.clone().unwrap() } else { declaration.name.clone() },
            table: Table {
                source: if declaration.cassandra { "cqlengine" } else { "sqlalchemy" }.to_string(),
                store: if declaration.cassandra { Some("Cassandra".to_string()) } else { store(file) },
                file: file.to_string(),
                line: declaration.line,
                ..Table::default()
            },
            ..Draft::default()
        };
        draft.table.stored_as = stored.filter(|stored| *stored != draft.name);
        // A joined subclass keeps only its own columns.
        let joined = declaration.stored_as.is_some() && parent;
        for base in family.iter().take(if joined { 1 } else { usize::MAX }).rev() {
            let (file, part) = all[base];
            for field in part.columns.iter().chain(part.typed.iter().filter(|_| declaration.sqlmodel)) {
                let name = &field.column.name;
                draft.table.columns.retain(|c| c.name != *name);
                draft.table.columns.push(field.column.clone());
                if let Some(stored) = field.stored_as.as_ref().filter(|stored| *stored != name) {
                    draft.table.aliases.insert(name.clone(), stored.clone());
                }
                if field.primary && !draft.table.primary.contains(name) {
                    draft.table.primary.push(name.clone());
                }
                if field.partition {
                    draft.table.partition.push(name.clone());
                }
                if field.unique {
                    draft.unique(vec![name.clone()]);
                } else if field.index {
                    draft.index(vec![name.clone()], false);
                }
                if let Some((_, declared)) = resolve(file, field.column.ty.trim_end_matches(']').rsplit('[').next().unwrap_or("")).map(|id| all[&id])
                    && !declared.values.is_empty()
                {
                    enums.insert(declared.name.clone(), declared.values.clone());
                }
            }
            if !part.primary.is_empty() {
                draft.table.primary.clone_from(&part.primary);
            }
            for unique in &part.unique {
                draft.unique(unique.clone());
            }
            for index in &part.indexes {
                draft.index(index.clone(), false);
            }
            keys.extend(part.keys.iter().map(|key| (drafts.len(), key.clone())));
            relationships.extend(part.relationships.iter().map(|r| (drafts.len(), r.clone())));
        }
        // A mixin comes first in the code, but the key is what one looks for.
        let primary = draft.table.primary.clone();
        draft.table.columns.sort_by_key(|c| !primary.contains(&c.name));
        // The first part of a Cassandra key is the partition.
        if declaration.cassandra && draft.table.partition.is_empty() {
            draft.table.partition.extend(primary.first().cloned());
        }
        if !draft.table.columns.is_empty() {
            drafts.push(draft);
        } else {
            let gone = drafts.len();
            keys.retain(|(i, _)| *i != gone);
            relationships.retain(|(i, _)| *i != gone);
        }
    }
    let words = |name: &str| {
        let mut words = data_links::words(name);
        if let Some(last) = words.last_mut() {
            *last = data_links::singular(last);
        }
        words
    };
    let find = |drafts: &[Draft], file: &str, name: &str| {
        let bare = name.rsplit('.').next().unwrap_or(name);
        orm::find(drafts, file, |d| d.stored() == bare)
            .or_else(|| orm::find(drafts, file, |d| d.name == bare))
            // A table name computed in a base class is usually the plural.
            .or_else(|| orm::find(drafts, file, |d| words(&d.name) == words(bare)))
    };
    for (from, key) in keys {
        let file = drafts[from].table.file.clone();
        let Some((table, _)) = key.to[0].rsplit_once('.') else { continue };
        let Some(to) = find(&drafts, &file, table) else { continue };
        let references: Vec<String> = key
            .to
            .iter()
            .filter_map(|to| to.rsplit('.').next())
            .map(|name| drafts[to].table.aliases.iter().find(|(_, stored)| *stored == name).map_or(name, |(property, _)| property).to_string())
            .collect();
        let typed = drafts[to].column(&references[0]).map(|c| c.ty.clone());
        let source = &mut drafts[from];
        // `Column(ForeignKey(…))` takes the type of the key it points at.
        if let ([field], Some(ty)) = (key.fields.as_slice(), typed)
            && let Some(column) = source.column(field).filter(|c| c.ty == "dynamic")
        {
            column.ty = ty;
        }
        let optional = source.table.columns.iter().any(|c| c.optional && key.fields.contains(&c.name));
        source.links.push(Reference {
            cardinality: if source.table.is_unique(&key.fields) { "1:1" } else { "N:1" },
            fields: key.fields,
            to,
            references,
            kind: Kind::Reference,
            optional,
            on_delete: key.on_delete,
        });
    }
    for (from, relationship) in relationships {
        let file = drafts[from].table.file.clone();
        if let Some(secondary) = &relationship.secondary {
            // Named by its variable or by its table.
            let variable = all.values().find(|(_, d)| d.plain && d.name == *secondary).and_then(|(_, d)| d.stored_as.clone());
            if let Some(join) = find(&drafts, &file, variable.as_deref().unwrap_or(secondary)) {
                drafts[join].table.join = true;
            }
            continue;
        }
        // `Parent.child` as a single object makes the key behind it unique.
        if relationship.single
            && let Some(child) = find(&drafts, &file, &relationship.target).filter(|child| *child != from)
            && !drafts[from].links.iter().any(|l| l.to == child)
        {
            let mut links = drafts[child].links.iter_mut().filter(|l| l.to == from);
            if let (Some(link), None) = (links.next(), links.next()) {
                link.cardinality = "1:1";
            }
        }
    }
    let used: BTreeSet<&str> = drafts.iter().flat_map(|d| &d.table.columns).map(|c| c.ty.as_str()).collect();
    for (name, values) in enums.into_iter().filter(|(name, _)| used.iter().any(|ty| ty.contains(name.as_str()))) {
        model.enums.entry(name).or_insert(values);
    }
    orm::commit(drafts, model);
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{links, model, rows};

    #[test]
    fn reads_declarative_models() {
        let model = model(&[
            ("requirements.txt", "SQLAlchemy==2.0\npsycopg2-binary>=2.9\n"),
            (
                "app/db.py",
                "from sqlalchemy.orm import DeclarativeBase\nimport sqlalchemy as sa\nclass Base(DeclarativeBase):\n    pass\nclass Stamped:\n    created_at = sa.Column(sa.DateTime, nullable=False)\n",
            ),
            ("app/roles.py", "import enum\nclass Role(str, enum.Enum):\n    ADMIN = \"admin\"\n    USER = \"user\"\n"),
            (
                "app/models.py",
                r#"
from typing import List, Optional
import sqlalchemy as sa
from sqlalchemy import Column, Enum, ForeignKey, Integer, String, Table, UniqueConstraint, Index
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .db import Base, Stamped
from .roles import Role

user_tags = Table(
    "user_tags", Base.metadata,
    Column("user_id", ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", sa.ForeignKey("tags.id"), primary_key=True),
)

class User(Stamped, Base):
    __tablename__ = "users"
    __table_args__ = (UniqueConstraint("email", "role"), Index("ix_role", "role"), {"schema": "public"})
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(120), unique=True)
    nickname: Mapped[Optional[str]]
    role: Mapped[Role] = mapped_column(Enum(Role), default=Role.USER)
    posts: Mapped[List["Post"]] = relationship(back_populates="author")
    profile: Mapped["Profile"] = relationship(back_populates="user")
    tags = relationship("Tag", secondary=user_tags)

class Profile(Base):
    __tablename__ = "profiles"
    id = Column(Integer, primary_key=True)
    user_id = Column(ForeignKey("users.id"), nullable=False)
    user = relationship("User", back_populates="profile")

class Post(Base):
    __tablename__ = "posts"
    id = Column("post_id", sa.Integer(), primary_key=True)
    author_id = Column(Integer, ForeignKey("public.users.id", ondelete="SET NULL"))
    price = Column(sa.Numeric(10, 2))

class Tag(Base):
    __tablename__ = "tags"
    id = Column(Integer, primary_key=True)

class NotATable:
    name: str
"#,
            ),
        ]);
        assert_eq!(model.tables.keys().collect::<Vec<_>>(), ["Post", "Profile", "Tag", "User", "user_tags"]);
        assert!(model.tables.values().all(|t| t.store.as_deref() == Some("PostgreSQL")));
        assert_eq!(rows(&model, "User"), ["id int", "created_at DateTime", "email String(120)", "nickname str?", "role Role"]);
        assert_eq!(rows(&model, "Post"), ["id Integer", "author_id Integer?", "price Numeric(10, 2)?"]);
        assert_eq!(rows(&model, "user_tags"), ["user_id int", "tag_id Integer"]);
        assert_eq!(model.enums["Role"], ["admin", "user"]);
        assert_eq!(model.tables["Post"].aliases["id"], "post_id");
        assert_eq!(model.tables["User"].unique, [vec!["email"], vec!["email", "role"]]);
        assert!(model.tables["user_tags"].join);
        assert_eq!(links(&model), ["Post.author_id N:1 User", "Profile.user_id 1:1 User", "user_tags.tag_id N:1 Tag", "user_tags.user_id N:1 User"]);
        assert_eq!(model.relations[0].on_delete.as_deref(), Some("SetNull"));
    }

    #[test]
    fn reads_flask_and_sqlmodel() {
        let model = model(&[
            (
                "shop/models.py",
                r#"
from shop import db
class OrderLine(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    item_id = db.Column(db.Integer, db.ForeignKey("item.id"))
class Item(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    parent_id = db.Column(db.Integer, db.ForeignKey("item.id"))
"#,
            ),
            (
                "heroes/models.py",
                r#"
from sqlmodel import Field, Relationship, SQLModel, create_engine
class HeroBase(SQLModel):
    name: str = Field(index=True)
class Hero(HeroBase, table=True):
    id: int | None = Field(default=None, primary_key=True)
    age: int | None = None
    team_id: int | None = Field(default=None, foreign_key="team.id")
    team: "Team" = Relationship(back_populates="heroes")
class Team(SQLModel, table=True):
    id: int = Field(primary_key=True)
    heroes: list["Hero"] = Relationship(back_populates="team")
engine = create_engine(f"sqlite:///{name}")
"#,
            ),
        ]);
        assert_eq!(model.tables["OrderLine"].stored_as.as_deref(), Some("order_line"));
        assert_eq!(rows(&model, "Hero"), ["id int", "name str", "age int?", "team_id int?"]);
        assert_eq!(links(&model), ["Hero.team_id N:1 Team", "Item.parent_id N:1 Item", "OrderLine.item_id N:1 Item"]);
        assert_eq!(model.tables["Hero"].store.as_deref(), Some("SQLite"));
    }

    #[test]
    fn reads_cassandra_models() {
        let model = model(&[(
            "m.py",
            r#"
from cassandra.cqlengine import columns
from cassandra.cqlengine.models import Model
class Reading(Model):
    __table_name__ = "readings"
    sensor = columns.Text(partition_key=True)
    day = columns.Date(partition_key=True)
    at = columns.DateTime(primary_key=True, clustering_order="DESC")
    values = columns.List(columns.Double)
"#,
        )]);
        let table = &model.tables["Reading"];
        assert_eq!((table.store.as_deref(), &table.partition[..]), (Some("Cassandra"), &["sensor".to_string(), "day".to_string()][..]));
        assert_eq!(table.primary, ["sensor", "day", "at"]);
        assert_eq!(rows(&model, "Reading"), ["sensor Text", "day Date", "at DateTime", "values List<Double>?"]);
    }
}
