//! TypeORM entities: columns, keys, relations and join tables.

use super::{
    data_links::Kind,
    js::{Class, Decorator, Source},
    model::{Column, Model, Table},
    orm::{self, Context, Draft, Reference},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

const MODULES: &[&str] = &["typeorm", "@subsquid/typeorm-store"];

struct Unit<'a, 's> {
    file: &'a str,
    source: &'s Source<'a>,
    class: Class<'a>,
}

/// A relation waits until every entity is known.
struct Pending {
    from: usize,
    /// The class that declares the property, which can be a base class.
    file: String,
    target: String,
    property: String,
    cardinality: &'static str,
    optional: bool,
    on_delete: Option<String>,
    line: usize,
    /// `name` and `referencedColumnName` of each join column.
    keys: Vec<(Option<String>, Option<String>)>,
    table: Option<JoinTable>,
}

#[derive(Default)]
struct JoinTable {
    name: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

impl<'a> Unit<'a, '_> {
    /// The TypeORM name of a decorator, whatever it was imported as.
    fn name(&self, decorator: &Decorator) -> Option<String> {
        let (module, name) = self.source.origin(&decorator.path)?;
        MODULES.contains(&module).then_some(name)
    }
    fn arguments(&self, decorator: &Decorator) -> Vec<Range<usize>> {
        decorator.open.map_or_else(Vec::new, |open| self.source.arguments(open))
    }
    fn options(&self, arguments: &[Range<usize>]) -> Option<Range<usize>> {
        arguments.iter().find(|a| self.source.punct(a.start, "{")).cloned()
    }
    /// The property names of `['a', 'b']` or `(user) => [user.a, user.b]`.
    fn properties(&self, arguments: &[Range<usize>]) -> Vec<String> {
        arguments
            .iter()
            .find_map(|a| {
                let open = a.clone().find(|&i| self.source.punct(i, "["))?;
                let names: Vec<String> = self
                    .source
                    .arguments(open)
                    .iter()
                    .filter_map(|n| self.source.string(n).map(str::to_string).or_else(|| Some(self.source.path(n)?.rsplit('.').next()?.to_string())))
                    .collect();
                (!names.is_empty()).then_some(names)
            })
            .unwrap_or_default()
    }
    fn flag(&self, options: &Option<Range<usize>>, key: &str) -> bool {
        options.as_ref().and_then(|o| self.source.entry(o, key)).is_some_and(|v| self.source.is_true(&v))
    }
    fn text(&self, options: &Option<Range<usize>>, key: &str) -> Option<String> {
        self.source.string(&self.source.entry(options.as_ref()?, key)?).map(str::to_string)
    }
}

pub(super) fn scan(context: &Context, model: &mut Model) {
    let mut units: Vec<Unit> = Vec::new();
    for (file, source) in context.scripts.mentioning(&["typeorm"]) {
        if source.imports.values().any(|(module, _)| MODULES.contains(module)) {
            units.extend(source.classes().into_iter().map(|class| Unit { file, source, class }));
        }
    }
    let mut named: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    for (i, unit) in units.iter().enumerate() {
        named.entry(unit.class.name).or_default().push(i);
    }
    let class = |file: &str, name: &str| -> Option<usize> {
        let found = named.get(name)?;
        let files: Vec<&str> = found.iter().map(|&i| units[i].file).collect();
        let closest = context.scripts.nearest(file, name, &files)?;
        found.iter().copied().find(|&i| units[i].file == closest)
    };
    // Base classes first, so that a class can redeclare what it inherits.
    let family = |start: usize| {
        let mut chain = vec![start];
        while let Some(base) = units[*chain.last().unwrap()].class.base.as_deref()
            && let Some(next) = class(units[*chain.last().unwrap()].file, base)
            && !chain.contains(&next)
        {
            chain.push(next);
        }
        chain.reverse();
        chain
    };
    let entity = |unit: &Unit| {
        unit.class.decorators.iter().find_map(|d| {
            matches!(unit.name(d)?.as_str(), "Entity" | "ViewEntity" | "ChildEntity" | "Entity_").then(|| d.clone())
        })
    };

    let mut drafts: Vec<Draft> = Vec::new();
    let mut pending = Vec::new();
    let mut embedded: BTreeMap<usize, usize> = BTreeMap::new();
    let mut queue: Vec<(usize, usize)> = Vec::new();
    for (i, unit) in units.iter().enumerate() {
        let Some(decorator) = entity(unit) else { continue };
        let arguments = unit.arguments(&decorator);
        let options = unit.options(&arguments);
        let name = arguments.first().and_then(|a| unit.source.string(a)).map(str::to_string).or_else(|| unit.text(&options, "name"));
        queue.push((drafts.len(), i));
        drafts.push(draft(unit, name, (context.store)(unit.file), false));
    }
    let mut enums = BTreeSet::new();
    let mut at = 0;
    while at < queue.len() {
        let (to, start) = queue[at];
        at += 1;
        for part in family(start) {
            let unit = &units[part];
            for decorator in &unit.class.decorators {
                let name = unit.name(decorator).unwrap_or_default();
                let arguments = unit.arguments(decorator);
                let columns = unit.properties(&arguments);
                match name.as_str() {
                    "Unique" => drafts[to].unique(columns),
                    "Index" => drafts[to].index(columns, unit.flag(&unit.options(&arguments), "unique")),
                    _ => {}
                }
            }
            for member in &unit.class.members {
                let mut relation: Option<Pending> = None;
                let mut joined = false;
                let (mut unique, mut index) = (false, false);
                // The relation first: `@JoinColumn()` can be written above it.
                let mut decorators: Vec<_> = member.decorators.iter().filter_map(|d| Some((unit.name(d)?, d))).collect();
                decorators.sort_by_key(|(name, _)| name.starts_with("Join"));
                for (name, decorator) in decorators {
                    let arguments = unit.arguments(decorator);
                    let options = unit.options(&arguments);
                    match name.trim_end_matches('_') {
                        "ManyToOne" | "OneToOne" | "ManyToMany" => {
                            let Some(target) = arguments.first().and_then(|a| unit.source.target(a)) else { continue };
                            let not_null = options.as_ref().and_then(|o| unit.source.entry(o, "nullable")).is_some_and(|v| !unit.source.is_true(&v));
                            relation = Some(Pending {
                                from: to,
                                file: unit.file.to_string(),
                                target,
                                property: member.name.to_string(),
                                cardinality: match name.trim_end_matches('_') {
                                    "ManyToOne" => "N:1",
                                    "OneToOne" => "1:1",
                                    _ => "N:N",
                                },
                                optional: !not_null,
                                on_delete: unit.text(&options, "onDelete").and_then(|rule| orm::on_delete(&rule)),
                                line: member.line,
                                keys: Vec::new(),
                                table: None,
                            });
                        }
                        "JoinColumn" => {
                            joined = true;
                            if let Some(relation) = &mut relation {
                                let list = arguments.first().filter(|a| unit.source.punct(a.start, "["));
                                let items = list.map_or_else(|| arguments.clone(), |a| unit.source.arguments(a.start));
                                for item in items {
                                    let item = Some(item);
                                    relation.keys.push((unit.text(&item, "name"), unit.text(&item, "referencedColumnName")));
                                }
                            }
                        }
                        "JoinTable" => {
                            joined = true;
                            let column = |key: &str| unit.text(&unit.source.entry(options.as_ref()?, key), "name");
                            if let Some(relation) = &mut relation {
                                let name = arguments.first().and_then(|a| unit.source.string(a)).map(str::to_string);
                                relation.table = Some(JoinTable {
                                    name: name.or_else(|| unit.text(&options, "name")),
                                    from: column("joinColumn"),
                                    to: column("inverseJoinColumn"),
                                });
                            }
                        }
                        "Index" => {
                            index = true;
                            unique |= unit.flag(&options, "unique");
                        }
                        "Unique" => unique = true,
                        kind if kind.ends_with("Column") => {
                            let link = column(context, &units, &class, unit, member, kind, &arguments, &options, &mut drafts[to], &mut enums);
                            if let Some((target, list, optional)) = link {
                                let known = drafts.len();
                                let index = *embedded.entry(target).or_insert(known);
                                if index == known {
                                    let store = drafts[to].table.store.clone();
                                    drafts.push(draft(&units[target], None, store, true));
                                    queue.push((index, target));
                                }
                                drafts[to].links.push(Reference::embedded(member.name, index, list, optional));
                            }
                        }
                        _ => {}
                    }
                }
                // Without a join column, the other side owns the key.
                pending.extend(relation.filter(|r| r.cardinality == "N:1" || joined));
                if drafts[to].column(member.name).is_some() {
                    if unique {
                        drafts[to].unique(vec![member.name.to_string()]);
                    } else if index {
                        drafts[to].index(vec![member.name.to_string()], false);
                    }
                }
            }
        }
    }
    let entities = queue.len() - embedded.len();
    relate(&mut drafts, pending, entities);
    for (file, name) in enums {
        if let Some(values) = context.scripts.enumeration(&file, &name) {
            model.enums.entry(name).or_insert(values);
        }
    }
    // An object id can only live in MongoDB, whatever the project depends on.
    for draft in &mut drafts {
        if draft.table.columns.iter().any(|c| c.object_id) {
            draft.table.store = Some("MongoDB".to_string());
        }
    }
    orm::commit(drafts, model);
}

fn draft(unit: &Unit, stored_as: Option<String>, store: Option<String>, embedded: bool) -> Draft {
    Draft {
        name: unit.class.name.to_string(),
        table: Table {
            source: "typeorm".to_string(),
            file: unit.file.to_string(),
            line: unit.class.line,
            stored_as: stored_as.filter(|name| name != unit.class.name),
            store,
            embedded,
            ..Table::default()
        },
        ..Draft::default()
    }
}

/// Adds a column. Returns the class it embeds, if any.
#[allow(clippy::too_many_arguments)]
fn column(
    context: &Context,
    units: &[Unit],
    class: &dyn Fn(&str, &str) -> Option<usize>,
    unit: &Unit,
    member: &super::js::Member,
    kind: &str,
    arguments: &[Range<usize>],
    options: &Option<Range<usize>>,
    draft: &mut Draft,
    enums: &mut BTreeSet<(String, String)>,
) -> Option<(usize, bool, bool)> {
    let source = unit.source;
    let optional = member.optional || unit.flag(options, "nullable") || member.ty.ends_with("| null");
    let declared = options.as_ref().and_then(|o| source.entry(o, "type")).or_else(|| arguments.first().filter(|a| !source.punct(a.start, "{")).cloned());
    let written = member.ty.trim_end_matches("| null").trim().to_string();
    let list = written.ends_with("[]") || written.starts_with("Array<") || unit.flag(options, "array");
    // `@Column(() => Address)` stores the object in this table.
    if let Some(range) = declared.as_ref().filter(|r| (*r).clone().any(|i| source.punct(i, "=>")))
        && let Some(target) = source.target(range).and_then(|name| class(unit.file, &name))
        && units[target].class.members.iter().any(|m| !m.decorators.is_empty())
    {
        let ty = format!("{}{}", units[target].class.name, if list { "[]" } else { "" });
        draft.add(Column { name: member.name.to_string(), ty, optional, line: member.line, object_id: false });
        return Some((target, list, optional));
    }
    let mut ty = declared.as_ref().and_then(|range| source.string(range)).map(str::to_string);
    let object_id = kind == "ObjectIdColumn" || written.trim_end_matches("[]") == "ObjectId" || written.trim_end_matches("[]") == "ObjectID";
    match kind {
        "PrimaryGeneratedColumn" => ty = ty.map(|t| if t == "increment" || t == "identity" { written.clone() } else { t }),
        "ObjectIdColumn" => ty = Some("ObjectId".to_string()),
        // Subsquid names the type in the decorator.
        "Column" | "PrimaryColumn" | "CreateDateColumn" | "UpdateDateColumn" | "DeleteDateColumn" | "VersionColumn" | "ViewColumn" => {}
        _ => ty = ty.or_else(|| Some(kind.trim_end_matches("Column").to_string()).filter(|t| !t.is_empty())),
    }
    if let Some(value) = options.as_ref().and_then(|o| source.entry(o, "enum")) {
        let name = source.path(&value).filter(|name| !name.contains('.'));
        enums.extend(name.iter().map(|name| (unit.file.to_string(), name.clone())));
        ty = name.or_else(|| orm::choices(source, &value)).or(ty);
    } else if let Some(size) = options.as_ref().and_then(|o| source.entry(o, "length"))
        && let Some(ty) = &mut ty
    {
        let size = source.text(size);
        let size = size.trim_matches('\'');
        if size.len() < 8 && size.bytes().all(|c| c.is_ascii_digit()) {
            *ty = format!("{ty}({size})");
        }
    }
    let mut ty = ty.unwrap_or_else(|| if written.is_empty() || written.len() > 60 { "dynamic".to_string() } else { written });
    if unit.flag(options, "array") && !ty.ends_with("[]") {
        ty.push_str("[]");
    }
    // A union of names may be an enum declared nearby.
    if ty.starts_with(char::is_uppercase) && context.scripts.enumeration(unit.file, &ty).is_some() {
        enums.insert((unit.file.to_string(), ty.clone()));
    }
    let primary = matches!(kind, "PrimaryGeneratedColumn" | "PrimaryColumn" | "ObjectIdColumn") || unit.flag(options, "primary");
    let name = member.name.to_string();
    draft.add(Column { name: name.clone(), ty, optional: optional && !primary, line: member.line, object_id });
    if primary && !draft.table.primary.contains(&name) {
        draft.table.primary.push(name.clone());
    }
    if unit.flag(options, "unique") {
        draft.unique(vec![name.clone()]);
    }
    // The name in the database is what a join column refers to.
    if let Some(stored) = unit.text(options, "name").filter(|stored| *stored != name) {
        draft.table.aliases.insert(name, stored);
    }
    None
}

fn relate(drafts: &mut Vec<Draft>, pending: Vec<Pending>, entities: usize) {
    for relation in pending {
        let Some(to) = orm::find(&drafts[..entities], &relation.file, |d| d.name == relation.target) else { continue };
        let target = &drafts[to];
        let primary = target.table.primary.clone();
        let key = |draft: &Draft, name: &str| {
            draft.table.columns.iter().find(|c| c.name == name).map_or(("dynamic".to_string(), false), |c| (c.ty.clone(), c.object_id))
        };
        if relation.cardinality == "N:N" {
            let table = relation.table.unwrap_or_default();
            let (Some(name), [own], [other]) = (table.name, drafts[relation.from].table.primary.as_slice(), primary.as_slice()) else {
                drafts[relation.from].links.push(Reference {
                    fields: Vec::new(),
                    to,
                    references: Vec::new(),
                    kind: Kind::Reference,
                    cardinality: "N:N",
                    optional: false,
                    on_delete: None,
                });
                continue;
            };
            let (own, other) = (own.clone(), other.clone());
            let default = |draft: &Draft, key: &str| {
                let mut stored = draft.stored().chars();
                stored.next().map(|c| c.to_lowercase().to_string()).unwrap_or_default() + stored.as_str() + &capital(key)
            };
            let from = &drafts[relation.from];
            let sides = [
                (table.from.unwrap_or_else(|| default(from, &own)), relation.from, own.clone(), key(from, &own)),
                (table.to.unwrap_or_else(|| default(&drafts[to], &other)), to, other.clone(), key(&drafts[to], &other)),
            ];
            let mut join = Draft {
                name,
                table: Table {
                    source: "typeorm".to_string(),
                    file: relation.file,
                    line: relation.line,
                    store: from.table.store.clone(),
                    join: true,
                    primary: sides.iter().map(|s| s.0.clone()).collect(),
                    ..Table::default()
                },
                ..Draft::default()
            };
            for (name, to, reference, (ty, object_id)) in sides {
                join.add(Column { name: name.clone(), ty, optional: false, line: relation.line, object_id });
                join.links.push(Reference {
                    fields: vec![name],
                    to,
                    references: vec![reference],
                    kind: Kind::Reference,
                    cardinality: "N:1",
                    optional: false,
                    on_delete: Some("Cascade".to_string()),
                });
            }
            drafts.push(join);
            continue;
        }
        // `@JoinColumn([{ … }, { … }])` is one composite key.
        let keys = if relation.keys.is_empty() { vec![(None, None)] } else { relation.keys };
        let (mut fields, mut references) = (Vec::new(), Vec::new());
        for (name, reference) in keys {
            let Some(reference) = reference.or_else(|| primary.first().cloned()) else { continue };
            let reference = property(&drafts[to], &reference);
            let (ty, object_id) = key(&drafts[to], &reference);
            let name = name.unwrap_or_else(|| relation.property.clone() + &capital(&reference));
            let from = &mut drafts[relation.from];
            let name = property(from, &name);
            from.add(Column { name: name.clone(), ty, optional: relation.optional, line: relation.line, object_id });
            fields.push(name);
            references.push(reference);
        }
        if fields.is_empty() {
            continue;
        }
        let from = &mut drafts[relation.from];
        if relation.cardinality == "1:1" {
            from.unique(fields.clone());
        }
        let optional = fields.iter().any(|f| from.table.columns.iter().any(|c| c.name == *f && c.optional));
        from.links.push(Reference {
            cardinality: if from.table.is_unique(&fields) { "1:1" } else { "N:1" },
            fields,
            to,
            references,
            kind: Kind::Reference,
            optional,
            on_delete: relation.on_delete,
        });
    }
}

fn capital(name: &str) -> String {
    let mut chars = name.chars();
    chars.next().map(|c| c.to_uppercase().to_string()).unwrap_or_default() + chars.as_str()
}

/// The property behind a column name.
fn property(draft: &Draft, column: &str) -> String {
    draft.table.aliases.iter().find(|(_, stored)| *stored == column).map_or_else(|| column.to_string(), |(name, _)| name.clone())
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{links, model, rows};

    #[test]
    fn reads_entities_relations_and_join_tables() {
        let model = model(&[
            ("package.json", r#"{"dependencies":{"typeorm":"1","pg":"8"}}"#),
            ("src/base.ts", "import { PrimaryGeneratedColumn, CreateDateColumn } from 'typeorm';\nexport abstract class Base {\n  @PrimaryGeneratedColumn('uuid') id: string;\n  @CreateDateColumn() createdAt: Date;\n}"),
            ("src/role.ts", "export enum Role { Admin = 'admin', User = 'user' }"),
            (
                "src/user.entity.ts",
                r#"
import { Entity, Column, OneToMany, OneToOne, ManyToMany, JoinTable, JoinColumn, Index, Unique } from 'typeorm';
import { Base } from './base';
import { Role } from './role';
export class Address { @Column() city: string; }
@Entity('users')
@Unique(['email'])
@Index(['name', 'role'])
export class User extends Base {
  @Column({ type: 'varchar', length: 80 }) email: string;
  @Column({ nullable: true }) name?: string
  @Column({ type: 'enum', enum: Role, default: Role.User })
  role: Role;
  @Column(() => Address) address: Address;
  @OneToMany(() => Post, (post) => post.author) posts: Post[];
  @OneToOne(() => Profile) @JoinColumn({ name: 'profile_id' }) profile: Profile;
  @ManyToMany(() => Tag)
  @JoinTable({ name: 'user_tags', joinColumn: { name: 'user_id' }, inverseJoinColumn: { name: 'tag_id' } })
  tags: Tag[];
  @ManyToMany(() => Tag) @JoinTable() muted: Tag[];
}
@Entity() export class Profile extends Base { @OneToOne(() => User, (u) => u.profile) user: User; }
@Entity() export class Tag extends Base {}
"#,
            ),
            (
                "src/post.entity.ts",
                r#"
import * as orm from 'typeorm';
import { User } from './user.entity';
import { Base } from './base';
@orm.Entity({ name: 'posts' })
export class Post extends Base {
  @orm.Column({ name: 'author_id' }) authorId: string;
  @orm.ManyToOne(() => User, (user) => user.posts, { onDelete: 'CASCADE', nullable: false })
  @orm.JoinColumn({ name: 'author_id' })
  author: User;
  @orm.ManyToOne('User') editor: User;
}"#,
            ),
        ]);
        assert!(model.tables.values().all(|t| t.store.as_deref() == Some("PostgreSQL")));
        assert_eq!(rows(&model, "User"), ["id uuid", "createdAt Date", "email varchar(80)", "name string?", "role Role", "address Address", "profile_id uuid?"]);
        assert_eq!(rows(&model, "Post"), ["id uuid", "createdAt Date", "authorId string", "editorId uuid?"]);
        assert_eq!(model.enums["Role"], ["admin", "user"]);
        assert_eq!(model.tables["User"].stored_as.as_deref(), Some("users"));
        assert_eq!(model.tables["User"].primary, ["id"]);
        assert!(model.tables["Address"].embedded && model.tables["user_tags"].join);
        assert_eq!(
            links(&model),
            [
                "Post.authorId N:1 User",
                "Post.editorId N:1 User",
                "User. N:N Tag",
                "User.address 1:1 Address embedded",
                "User.profile_id 1:1 Profile",
                "user_tags.tag_id N:1 Tag",
                "user_tags.user_id N:1 User"
            ]
        );
        assert_eq!(model.relations.iter().find(|r| r.from == "Post.authorId").unwrap().on_delete.as_deref(), Some("Cascade"));
    }

    #[test]
    fn object_ids_mean_mongodb() {
        let model = model(&[(
            "src/item.ts",
            "import { Entity, ObjectIdColumn, Column, ObjectId } from 'typeorm'\n@Entity() class Item { @ObjectIdColumn() _id: ObjectId\n @Column() ownerId: ObjectId }",
        )]);
        assert_eq!(model.tables["Item"].store.as_deref(), Some("MongoDB"));
        assert!(model.tables["Item"].columns.iter().all(|c| c.object_id));
    }
}
