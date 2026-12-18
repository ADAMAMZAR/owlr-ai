//! Small projects for the schema tests.
use super::{data_links::Kind, model::Model};
use std::fs;

pub(super) fn model(files: &[(&str, &str)]) -> Model {
    let dir = tempfile::tempdir().unwrap();
    for (file, text) in files {
        let path = dir.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    super::build(dir.path()).unwrap()
}

pub(super) fn rows(model: &Model, table: &str) -> Vec<String> {
    let columns = &model.tables.get(table).unwrap_or_else(|| panic!("{table} in {:?}", model.tables.keys())).columns;
    columns.iter().map(|c| format!("{} {}{}", c.name, c.ty, if c.optional { "?" } else { "" })).collect()
}

pub(super) fn links(model: &Model) -> Vec<String> {
    let kind = |k: Kind| if k == Kind::Embedded { " embedded" } else { "" };
    let mut links: Vec<_> = model
        .data_links
        .iter()
        .map(|l| format!("{}.{} {} {}{}", l.from, l.fields.join("+"), l.cardinality, l.to, kind(l.kind)))
        .collect();
    links.sort();
    links
}
