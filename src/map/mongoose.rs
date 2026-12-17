//! Mongoose collections, written as schema objects or as NestJS classes.

use super::{
    data_links::Kind,
    js::Source,
    model::{Column, Model, Table},
    orm::{self, Context, Draft, Reference},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

/// A field that stores a named schema or class.
struct Embed {
    from: usize,
    field: String,
    file: String,
    name: String,
    list: bool,
    optional: bool,
}

#[derive(Default)]
struct Reader {
    drafts: Vec<Draft>,
    /// Schema variables and decorated classes: name → file and draft.
    schemas: BTreeMap<String, Vec<(String, usize)>>,
    /// Inline schemas, by file and position of their `new`.
    inline: BTreeMap<(String, usize), usize>,
    embeds: Vec<Embed>,
    /// File and target model of each `ref`.
    references: Vec<(usize, String, String, Reference)>,
    models: BTreeSet<usize>,
    enums: BTreeSet<(String, String)>,
}

/// What the options of a field say, wherever they are nested.
#[derive(Default)]
struct Options {
    required: bool,
    unique: bool,
    index: bool,
    reference: Option<String>,
    choices: Option<String>,
    /// An enum declared somewhere else.
    enumeration: Option<String>,
    of: Option<String>,
}

struct Field<'a> {
    draft: usize,
    name: &'a str,
    line: usize,
    depth: usize,
}

fn is_mongoose(source: &Source, path: &str, member: &str) -> bool {
    source.origin(path).is_some_and(|(module, name)| module == "mongoose" && name == member)
}

/// The variable assigned at `at`, as in `const UserSchema: Schema<User> = …`.
fn variable<'a>(source: &Source<'a>, at: usize) -> Option<&'a str> {
    if at == 0 || !source.punct(at - 1, "=") {
        return None;
    }
    let start = (at.saturating_sub(40)..at).rfind(|&i| matches!(source.t[i].text, "const" | "let" | "var"))?;
    Some(source.t.get(start + 1)?.text)
}

/// Skips `<Generic, Arguments>` and returns the parenthesis after it.
fn call(source: &Source, mut at: usize) -> Option<usize> {
    if source.punct(at, "<") {
        let end = at + 60;
        while at < end && !source.punct(at, "(") {
            at += 1;
        }
    }
    source.punct(at, "(").then_some(at)
}

/// The dotted name that starts at `at`, and the token after it.
fn dotted(source: &Source, at: usize) -> (String, usize) {
    let mut end = at + 1;
    while source.punct(end, ".") {
        end += 2;
    }
    (source.path(&(at..end)).unwrap_or_default(), end)
}

impl Options {
    fn read(&mut self, source: &Source, value: &Range<usize>) {
        for entry in source.entries(value.start) {
            let start = entry.value.start;
            let on = source.is_true(&entry.value) || source.punct(start, "{");
            match entry.key {
                // `[true, 'message']`
                "required" => self.required |= on || source.punct(start, "[") && source.is_true(&(start + 1..start + 2)),
                "unique" => self.unique |= on || source.punct(start, "["),
                "index" => self.index |= on,
                "ref" => self.reference = source.target(&entry.value),
                "of" => self.of = source.path(&entry.value),
                "enum" => {
                    let range = source.entry(&entry.value, "values").unwrap_or(entry.value);
                    self.choices = orm::choices(source, &range);
                    // `Object.values(Role)` lists an enum.
                    let (path, open) = dotted(source, range.start);
                    self.enumeration =
                        if path == "Object.values" { source.path(&(open + 1..source.close(open))) } else { source.path(&range) };
                }
                _ => {}
            }
        }
    }
}

impl Reader {
    fn draft(&mut self, name: &str, file: &str, line: usize, embedded: bool) -> usize {
        self.drafts.push(Draft {
            name: name.to_string(),
            table: Table {
                source: "mongoose".to_string(),
                store: Some("MongoDB".to_string()),
                file: file.to_string(),
                line,
                embedded,
                ..Table::default()
            },
            ..Draft::default()
        });
        self.drafts.len() - 1
    }

    fn settings(&mut self, source: &Source, draft: usize, options: Option<&Range<usize>>) {
        let option = |key: &str| options.and_then(|o| source.entry(o, key));
        let draft = &mut self.drafts[draft];
        draft.table.stored_as = option("collection").and_then(|v| source.string(&v)).map(str::to_string);
        if option("timestamps").is_some_and(|v| source.is_true(&v) || source.punct(v.start, "{")) {
            for name in ["createdAt", "updatedAt"] {
                draft.add(Column { name: name.to_string(), ty: "Date".to_string(), ..Column::default() });
            }
        }
        // Every document has an id, declared or not.
        let without = option("_id").is_some_and(|v| !source.is_true(&v));
        if draft.column("_id").is_none() && !without {
            let id = Column { name: "_id".to_string(), ty: "ObjectId".to_string(), object_id: true, ..Column::default() };
            draft.table.columns.insert(0, id);
        }
        if draft.column("_id").is_some() {
            draft.table.primary = vec!["_id".to_string()];
        }
    }

    fn object(&mut self, context: &Context, file: &str, source: &Source, draft: usize, open: usize, depth: usize) {
        for entry in source.entries(open) {
            if entry.key != "..." {
                let field = Field { draft, name: entry.key, line: entry.line, depth };
                self.field(context, file, source, field, entry.value, Options::default());
            }
        }
    }

    fn field(&mut self, context: &Context, file: &str, source: &Source, field: Field, mut value: Range<usize>, mut options: Options) {
        let Field { draft, name, line, depth } = field;
        let mut list = false;
        for _ in 0..8 {
            if let Some(arrow) = value.clone().find(|&i| source.punct(i, "=>")).filter(|_| source.punct(value.start, "(")) {
                value = arrow + 1..value.end;
            } else if source.punct(value.start, "[") {
                list = true;
                value = source.arguments(value.start).into_iter().next().unwrap_or(0..0);
            } else if let Some(inner) = source.entry(&value, "type").filter(|inner| source.entry(inner, "type").is_none()) {
                options.read(source, &value);
                value = inner;
            } else {
                break;
            }
        }
        let optional = !options.required && !list && name != "_id";
        let mut object_id = false;
        let nested = if source.punct(value.start, "{") && !value.is_empty() {
            Some(value.start)
        } else if source.t.get(value.start).is_some_and(|t| t.word("new")) {
            call(source, dotted(source, value.start + 1).1).map(|open| open + 1).filter(|&open| source.punct(open, "{"))
        } else {
            None
        };
        let mut ty = if let Some(open) = nested.filter(|_| depth < 6) {
            let id = format!("{}.{name}", self.drafts[draft].name);
            let child = self.draft(&id, file, line, true);
            self.object(context, file, source, child, open, depth + 1);
            self.drafts[draft].links.push(Reference::embedded(name, child, list, optional));
            id
        } else {
            let path = source.path(&value).or_else(|| source.string(&value).map(str::to_string)).unwrap_or_default();
            match path.rsplit('.').next().unwrap_or("") {
                "ObjectId" | "ObjectID" => {
                    object_id = true;
                    "ObjectId".to_string()
                }
                "" | "Mixed" | "Object" | "any" | "unknown" => "Mixed".to_string(),
                "string" => "String".to_string(),
                "number" => "Number".to_string(),
                "boolean" => "Boolean".to_string(),
                "Map" => match &options.of {
                    Some(of) => format!("Map<{}>", of.rsplit('.').next().unwrap_or(of)),
                    None => "Map".to_string(),
                },
                plain @ ("String" | "Number" | "Boolean" | "Date" | "Buffer" | "Decimal128" | "BigInt" | "UUID" | "Double" | "Int32") => {
                    plain.to_string()
                }
                other => {
                    self.embeds.push(Embed {
                        from: draft,
                        field: name.to_string(),
                        file: file.to_string(),
                        name: other.to_string(),
                        list,
                        optional,
                    });
                    other.strip_suffix("Schema").filter(|s| !s.is_empty()).unwrap_or(other).to_string()
                }
            }
        };
        if let Some(choices) = options.choices {
            ty = choices;
        } else if let Some(name) = options.enumeration.filter(|name| context.scripts.enumeration(file, name).is_some()) {
            self.enums.insert((file.to_string(), name.clone()));
            ty = name;
        }
        if list {
            ty.push_str("[]");
        }
        let names = vec![name.to_string()];
        let target = &mut self.drafts[draft];
        target.add(Column { name: name.to_string(), ty, optional, line, object_id });
        if options.unique {
            target.unique(names.clone());
        } else if options.index {
            target.index(names.clone(), false);
        }
        if let Some(model) = options.reference {
            let reference = Reference {
                fields: names,
                to: 0,
                references: vec!["_id".to_string()],
                kind: Kind::Reference,
                cardinality: if list { "N:N" } else if options.unique { "1:1" } else { "N:1" },
                optional,
                on_delete: None,
            };
            self.references.push((draft, file.to_string(), model, reference));
        }
    }

    /// The schema called `name` that `file` means.
    fn schema(&self, context: &Context, file: &str, name: &str) -> Option<usize> {
        let found = self.schemas.get(name)?;
        let files: Vec<&str> = found.iter().map(|(file, _)| file.as_str()).collect();
        let closest = context.scripts.nearest(file, name, &files)?;
        found.iter().find(|(file, _)| file == closest).map(|(_, draft)| *draft)
    }

    fn name(&mut self, name: &str, file: &str, draft: usize) {
        self.schemas.entry(name.to_string()).or_default().push((file.to_string(), draft));
    }

    /// Classes with `@Schema()` and `@Prop()`.
    fn classes(&mut self, context: &Context, file: &str, source: &Source) {
        let is = |name: &str, path: &str| source.origin(path).is_some_and(|o| o.0 == "@nestjs/mongoose" && o.1 == name);
        for class in source.classes() {
            let decorator = class.decorators.iter().find(|d| is("Schema", &d.path));
            if decorator.is_none() && !class.members.iter().flat_map(|m| &m.decorators).any(|d| is("Prop", &d.path)) {
                continue;
            }
            let draft = self.draft(class.name, file, class.line, decorator.is_none());
            for member in &class.members {
                let Some(prop) = member.decorators.iter().find(|d| is("Prop", &d.path)) else { continue };
                let argument = prop.open.and_then(|open| source.arguments(open).into_iter().next());
                let mut options = Options::default();
                let field = Field { draft, name: member.name, line: member.line, depth: 0 };
                let value = match argument {
                    Some(argument) if source.punct(argument.start, "{") => {
                        options.read(source, &argument);
                        source.entry(&argument, "type")
                    }
                    // `raw({ … })` nests a plain object.
                    Some(argument) if source.punct(argument.start + 1, "(") => Some(argument.start + 2..argument.end - 1),
                    argument => argument,
                };
                if let Some(value) = value {
                    self.field(context, file, source, field, value, options);
                    continue;
                }
                // The type comes from TypeScript. Read it as if it were a value.
                let written = member.ty.trim_end_matches("| null").trim();
                let item = written.strip_suffix("[]").or_else(|| written.strip_prefix("Array<")?.strip_suffix('>'));
                let text = item.map_or_else(|| written.to_string(), |item| format!("[{item}]"));
                let annotation = Source::parse(&text);
                self.field(context, file, &annotation, field, 0..annotation.t.len(), options);
            }
            if let Some(decorator) = decorator {
                let arguments = decorator.open.map(|open| source.arguments(open)).unwrap_or_default();
                self.settings(source, draft, arguments.first());
            }
            self.name(class.name, file, draft);
        }
    }

    fn literals(&mut self, context: &Context, file: &str, source: &Source) {
        for at in 0..source.t.len() {
            let before = |n: usize| at.checked_sub(n).map_or("", |i| source.t[i].text);
            if source.t[at].word("new") {
                let (path, end) = dotted(source, at + 1);
                // A schema written inside a field belongs to that field.
                let inside = before(1) == "[" || before(1) == ":" && before(2) != "schema";
                if inside || !is_mongoose(source, &path, "Schema") {
                    continue;
                }
                let Some(open) = call(source, end) else { continue };
                let arguments = source.arguments(open);
                let Some(body) = arguments.first().filter(|a| source.punct(a.start, "{")) else { continue };
                let name = variable(source, at);
                let label = name.unwrap_or("Schema");
                let label = label.strip_suffix("Schema").filter(|s| !s.is_empty()).unwrap_or(label);
                let draft = self.draft(label, file, source.t[at].line, false);
                self.object(context, file, source, draft, body.start, 0);
                self.settings(source, draft, arguments.get(1));
                self.inline.insert((file.to_string(), at), draft);
                if let Some(name) = name {
                    self.name(name, file, draft);
                }
            } else if source.t[at].word("createForClass") && source.punct(at + 1, "(") {
                // `const UserSchema = SchemaFactory.createForClass(User)`
                let class = source.path(&(at + 2..source.close(at + 1)));
                if let Some(name) = variable(source, at.saturating_sub(2))
                    && let Some(draft) = class.and_then(|class| self.schema(context, file, &class))
                {
                    self.name(name, file, draft);
                }
            }
        }
    }

    /// `model('User', UserSchema)`, `forFeature([{ name, schema }])` and
    /// `UserSchema.index({ … })`.
    fn uses(&mut self, context: &Context, file: &str, source: &Source) {
        for at in 0..source.t.len() {
            let token = &source.t[at];
            if token.word("model") {
                let Some(arguments) = call(source, at + 1).map(|open| source.arguments(open)) else { continue };
                let (Some(name), Some(schema)) = (arguments.first().and_then(|a| source.target(a)), arguments.get(1)) else { continue };
                let collection = arguments.get(2).and_then(|a| source.string(a));
                self.register(context, file, source, &name, schema, collection);
            } else if token.word("forFeature") && source.punct(at + 1, "(") {
                let Some(list) = source.arguments(at + 1).into_iter().next().filter(|a| source.punct(a.start, "[")) else { continue };
                for item in source.arguments(list.start) {
                    let collection = source.entry(&item, "collection").and_then(|c| source.string(&c));
                    if let (Some(name), Some(schema)) = (source.entry(&item, "name"), source.entry(&item, "schema"))
                        && let Some(name) = source.target(&name)
                    {
                        self.register(context, file, source, &name, &schema, collection);
                    }
                }
            } else if token.word("index") && at > 1 && source.punct(at - 1, ".") && source.punct(at + 1, "(") {
                let arguments = source.arguments(at + 1);
                let Some(draft) = self.schema(context, file, source.t[at - 2].text) else { continue };
                let keys = arguments.first().map(|a| source.entries(a.start)).unwrap_or_default();
                let option = |key: &str| arguments.get(1).and_then(|o| source.entry(o, key));
                let unique = option("unique").is_some_and(|v| source.is_true(&v)) && option("partialFilterExpression").is_none();
                self.drafts[draft].index(keys.iter().map(|e| e.key.to_string()).collect(), unique);
            }
        }
    }

    fn register(&mut self, context: &Context, file: &str, source: &Source, name: &str, schema: &Range<usize>, collection: Option<&str>) {
        let draft = self.inline.get(&(file.to_string(), schema.start)).copied().or_else(|| {
            let path = source.path(schema)?;
            self.schema(context, file, path.rsplit('.').next()?)
        });
        let Some(index) = draft else { return };
        self.models.insert(index);
        // Nested objects carry the name of the schema they were read in.
        let old = std::mem::replace(&mut self.drafts[index].name, name.to_string());
        if old != name {
            self.rename(index, &old, name);
        }
        if let Some(collection) = collection {
            self.drafts[index].table.stored_as = Some(collection.to_string());
        }
    }

    fn rename(&mut self, index: usize, old: &str, name: &str) {
        let parts: Vec<(usize, String)> =
            self.drafts[index].links.iter().filter(|l| l.kind == Kind::Embedded).map(|l| (l.to, l.fields[0].clone())).collect();
        for (part, field) in parts {
            let Some(rest) = self.drafts[part].name.strip_prefix(old).filter(|rest| rest.starts_with('.')) else { continue };
            let (before, after) = (self.drafts[part].name.clone(), format!("{name}{rest}"));
            if let Some(column) = self.drafts[index].column(&field) {
                column.ty = column.ty.replace(&before, &after);
            }
            self.drafts[part].name.clone_from(&after);
            self.rename(part, &before, &after);
        }
    }
}

pub(super) fn scan(context: &Context, model: &mut Model) {
    let mut reader = Reader::default();
    let files: Vec<_> = context
        .scripts
        .mentioning(&["mongoose"])
        .filter(|(_, source)| source.imports.values().any(|(module, _)| matches!(*module, "mongoose" | "@nestjs/mongoose")))
        .collect();
    for (file, source) in &files {
        reader.classes(context, file, source);
    }
    for (file, source) in &files {
        reader.literals(context, file, source);
    }
    for (file, source) in &files {
        reader.uses(context, file, source);
    }
    for embed in std::mem::take(&mut reader.embeds) {
        let Some(to) = reader.schema(context, &embed.file, &embed.name).filter(|to| *to != embed.from) else { continue };
        reader.drafts[embed.from].links.push(Reference::embedded(&embed.field, to, embed.list, embed.optional));
        // A schema that is only a part of others has no collection of its own.
        let table = &mut reader.drafts[to].table;
        if !reader.models.contains(&to) && !table.embedded {
            table.embedded = true;
            // Implicit ids of subdocuments are noise.
            table.columns.retain(|c| c.name != "_id" || c.line != 0);
            table.primary.clear();
        }
    }
    for (file, name) in std::mem::take(&mut reader.enums) {
        if let Some(values) = context.scripts.enumeration(&file, &name) {
            model.enums.entry(name).or_insert(values);
        }
    }
    let mut drafts = reader.drafts;
    hide_copies(context, &mut drafts);
    for (from, file, target, reference) in reader.references {
        if let Some(to) = orm::find(&drafts, &file, |d| d.name == target && !d.table.embedded) {
            drafts[from].links.push(Reference { to, ..reference });
        }
    }
    orm::commit(drafts, model);
}

/// A migration or a seed often repeats a model as it was at the time.
fn hide_copies(context: &Context, drafts: &mut [Draft]) {
    let past = |file: &str| file.split('/').any(|part| matches!(part, "migrations" | "migration" | "seeds" | "seed" | "seeders" | "scripts"));
    let identity = |d: &Draft| (context.scripts.project.owner(&d.table.file).to_string(), d.name.clone());
    let current: BTreeSet<(String, String)> = drafts.iter().filter(|d| !d.table.embedded && !past(&d.table.file)).map(identity).collect();
    let mut hidden: Vec<usize> =
        (0..drafts.len()).filter(|&i| past(&drafts[i].table.file) && current.contains(&identity(&drafts[i]))).collect();
    while let Some(i) = hidden.pop() {
        if !std::mem::replace(&mut drafts[i].skip, true) {
            let parts: Vec<usize> = drafts[i].links.iter().filter(|l| l.kind == Kind::Embedded).map(|l| l.to).collect();
            let file = drafts[i].table.file.clone();
            hidden.extend(parts.into_iter().filter(|&part| drafts[part].table.file == file));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::fixtures::{links, model, rows};

    #[test]
    fn reads_schema_objects() {
        let model = model(&[
            (
                "src/models/user.js",
                r#"
const mongoose = require('mongoose');
const { Schema } = mongoose;
const AddressSchema = new Schema({ city: String, zip: { type: String, required: true } }, { _id: false });
const UserSchema = new Schema({
  email: { type: String, required: [true, 'missing'], unique: true, lowercase: true },
  role: { type: String, enum: ['admin', 'user'], default: 'user' },
  address: AddressSchema,
  location: { type: { type: String, enum: ['Point'] }, coordinates: [Number] },
  friends: [{ type: Schema.Types.ObjectId, ref: 'User' }],
  settings: { theme: String, owner: { type: mongoose.Types.ObjectId, ref: 'User' } },
  scores: { type: Map, of: Number },
}, { timestamps: true, collection: 'people' });
UserSchema.index({ role: 1, email: -1 });
module.exports = mongoose.model('User', UserSchema);
"#,
            ),
            (
                "src/models/order.ts",
                r#"
import mongoose, { Schema, model, Document } from "mongoose";
interface IOrder extends Document { total: number }
const PurchaseSchema: Schema<IOrder> = new Schema<IOrder>({
  customer: { type: Schema.Types.ObjectId, ref: "User", required: true },
  lines: [{ sku: { type: String, required: true }, product: { type: Schema.Types.ObjectId, ref: "Product" } }],
});
export default mongoose.models.Order || model<IOrder>("Order", PurchaseSchema);
export const Product = model("Product", new Schema({ name: String, invoiceId: Schema.Types.ObjectId }));
"#,
            ),
            (
                "src/migrations/001.ts",
                "import mongoose from 'mongoose';\nconst orderSchema = new mongoose.Schema({ old: { a: String } });\nconst Order = mongoose.model('Order', orderSchema);",
            ),
        ]);
        assert_eq!(
            rows(&model, "User"),
            [
                "_id ObjectId", "email String", "role 'admin' | 'user'?", "address Address?", "location User.location?", "friends ObjectId[]",
                "settings User.settings?", "scores Map<Number>?", "createdAt Date", "updatedAt Date"
            ]
        );
        let user = &model.tables["User"];
        assert_eq!((user.stored_as.as_deref(), user.store.as_deref(), &user.primary[0][..]), (Some("people"), Some("MongoDB"), "_id"));
        assert_eq!((&user.unique, &user.indexes), (&vec![vec!["email".to_string()]], &vec![vec!["role".to_string(), "email".to_string()]]));
        assert_eq!(rows(&model, "Address"), ["city String?", "zip String"]);
        assert!(model.tables["Address"].embedded && model.tables["User.location"].embedded);
        assert_eq!(rows(&model, "User.location"), ["type 'Point'?", "coordinates Number[]"]);
        assert_eq!(rows(&model, "Order"), ["_id ObjectId", "customer ObjectId", "lines Order.lines[]"]);
        assert_eq!(
            links(&model),
            [
                "Order.customer N:1 User",
                "Order.lines 1:N Order.lines embedded",
                "Order.lines.product N:1 Product",
                "User.address 1:1 Address embedded",
                "User.friends N:N User",
                "User.location 1:1 User.location embedded",
                "User.settings 1:1 User.settings embedded",
                "User.settings.owner N:1 User"
            ]
        );
        assert_eq!(model.tables.len(), 7);
    }

    #[test]
    fn reads_nest_classes() {
        let model = model(&[
            (
                "src/schemas/cat.schema.ts",
                r#"
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import mongoose, { HydratedDocument, Types } from 'mongoose';
import { Owner } from './owner.schema';
import { Mood } from './mood';
class Toy { @Prop({ required: true }) name: string }
@Schema({ timestamps: true })
export class Cat {
  @Prop({ required: true, unique: true })
  name: string;
  @Prop() age?: number
  @Prop([String]) tags: string[];
  @Prop({ type: mongoose.Schema.Types.ObjectId, ref: 'Owner' }) owner: Owner;
  @Prop({ type: [{ type: Types.ObjectId, ref: Cat.name }] }) friends: Cat[];
  @Prop({ type: String, enum: Mood }) mood: Mood;
  @Prop() toys: Toy[];
}
export const CatSchema = SchemaFactory.createForClass(Cat);
CatSchema.index({ name: 1, age: 1 }, { unique: true });
"#,
            ),
            ("src/schemas/mood.ts", "export enum Mood { Calm = 'calm', Angry = 'angry' }"),
            (
                "src/schemas/owner.schema.ts",
                "import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';\n@Schema()\nexport class Owner { @Prop() name: string }\nexport const OwnerSchema = SchemaFactory.createForClass(Owner);",
            ),
            (
                "src/app.module.ts",
                "import { MongooseModule } from '@nestjs/mongoose';\nimport { Cat, CatSchema } from './schemas/cat.schema';\nMongooseModule.forFeature([{ name: Cat.name, schema: CatSchema, collection: 'kitties' }]);",
            ),
        ]);
        assert_eq!(
            rows(&model, "Cat"),
            [
                "_id ObjectId", "name String", "age Number?", "tags String[]", "owner ObjectId?", "friends ObjectId[]", "mood Mood?", "toys Toy[]",
                "createdAt Date", "updatedAt Date"
            ]
        );
        assert_eq!(model.enums["Mood"], ["calm", "angry"]);
        assert_eq!(model.tables["Cat"].stored_as.as_deref(), Some("kitties"));
        assert_eq!(model.tables["Cat"].unique, [vec!["name"], vec!["name", "age"]]);
        assert_eq!(links(&model), ["Cat.friends N:N Cat", "Cat.owner N:1 Owner", "Cat.toys 1:N Toy embedded"]);
    }
}
