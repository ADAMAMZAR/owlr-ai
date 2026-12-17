//! Reads the index codegraph keeps in `.codegraph/codegraph.db`, for the
//! lookups of the AI-Assisted Scan. Scans never use it.
//!
//! The database is opened read-only and never locked for writing, so a
//! running codegraph daemon is not disturbed. A file whose content changed
//! since it was indexed is reported as stale, and its facts are left out.

use super::{evidence::Relation, model::Route, scan::Project};
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt::Write as _,
    path::Path,
};

pub struct Index {
    pub dependencies: Vec<(String, String, Relation)>,
    /// Routes found in files whose indexed content matches the disk.
    pub routes: Vec<Route>,
    /// Files that changed, or appeared, after the last index.
    pub stale: BTreeSet<String>,
}

pub fn load(root: &Path, project: &Project) -> Result<Option<Index>, String> {
    let Some(path) = super::config::local_file(root, ".codegraph", "codegraph.db")
        .map_err(|e| format!("codegraph: {e}"))? else { return Ok(None) };
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let db = Connection::open_with_flags(&path, flags).map_err(|e| format!("codegraph: {e}"))?;
    let snapshot = db.unchecked_transaction().map_err(|e| format!("codegraph: {e}"))?;
    read(&snapshot, root, project).map(Some).map_err(|e| format!("codegraph: {e}"))
}

fn read(db: &Connection, root: &Path, project: &Project) -> rusqlite::Result<Index> {
    let mut hashes = BTreeMap::new();
    let mut statement = db.prepare("SELECT path, content_hash FROM files")?;
    for row in statement.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))? {
        let (file, hash) = row?;
        hashes.insert(file.replace('\\', "/"), hash);
    }
    let mut stale = BTreeSet::new();
    let mut checked = BTreeSet::new();
    let mut fresh = |file: &str| {
        // A provider path is never a license to read outside the discovered files.
        if !project.files.contains(file) {
            return false;
        }
        if checked.insert(file.to_owned()) {
            let matches = hashes.get(file).is_some_and(|expected| {
                if let Some(text) = project.texts.get(file) {
                    return sha256(text.as_bytes()) == *expected;
                }
                // Other languages are read only when the index supplies a fact.
                let path = root.join(file);
                path.symlink_metadata().is_ok_and(|m| m.is_file() && m.len() <= super::scan::MAX_TEXT)
                    && super::config::inside(root, file)
                    && super::config::bounded(&path, super::scan::MAX_TEXT).is_ok_and(|bytes| sha256(&bytes) == *expected)
            });
            if !matches {
                stale.insert(file.to_owned());
            }
        }
        !stale.contains(file)
    };
    for (file, _) in project.code_files() {
        fresh(file);
    }

    // A route node references the method that handles it.
    let mut statement = db.prepare(
        "SELECT r.id, r.name, r.file_path, m.qualified_name, m.file_path
           FROM nodes r
           LEFT JOIN edges e ON e.source = r.id AND e.kind = 'references'
           LEFT JOIN nodes m ON m.id = e.target AND m.kind IN ('method', 'function')
          WHERE r.kind = 'route'
          ORDER BY r.id, m.qualified_name IS NULL, m.qualified_name, m.file_path",
    )?;
    let mut routes: BTreeMap<String, Route> = BTreeMap::new();
    for row in statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?, row.get::<_, Option<String>>(4)?))
    })? {
        let (id, name, file, handler, handler_file) = row?;
        let file = file.replace('\\', "/");
        if routes.contains_key(&id) || !fresh(&file) {
            continue;
        }
        let handler = handler.filter(|_| handler_file.is_some_and(|path| fresh(&path.replace('\\', "/"))));
        let Some((method, path)) = name.split_once(' ') else { continue };
        let method = method.to_ascii_uppercase();
        let protocol = Route::indexed_protocol(&method).map(str::to_owned);
        routes.insert(
            id,
            Route {
                line: None,
                protocol,
                method,
                path: path.to_string(),
                handler: handler.map(|h| h.replace("::", ".")).unwrap_or_default(),
                file,
                source: "codegraph".to_string(),
                access: Default::default(),
                mount_hint: false,
            },
        );
    }
    let mut statement = db.prepare(
        "SELECT DISTINCT a.file_path, b.file_path, e.kind FROM edges e
         JOIN nodes a ON a.id=e.source JOIN nodes b ON b.id=e.target
         WHERE e.kind IN ('calls','imports') AND a.file_path <> b.file_path
         ORDER BY a.file_path, b.file_path, e.kind LIMIT 200001"
    )?;
    let mut dependencies = Vec::new();
    for (index, row) in statement.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
    })?.enumerate() {
        if index >= 200_000 { return Err(rusqlite::Error::InvalidQuery); }
        let (from, to, kind) = row?;
        let (from, to) = (from.replace('\\', "/"), to.replace('\\', "/"));
        if fresh(&from) && fresh(&to) {
            dependencies.push((from, to, if kind == "calls" { Relation::Call } else { Relation::Import }));
        }
    }
    Ok(Index { routes: routes.into_values().collect(), stale, dependencies })
}

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().fold(String::with_capacity(64), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_routes_and_detects_stale_files() {
        let project_dir = tempfile::tempdir().unwrap();
        let root = project_dir.path();
        fs::create_dir_all(root.join(".codegraph")).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.controller.ts"), "indexed").unwrap();
        fs::write(root.join("src/b.controller.ts"), "changed after indexing").unwrap();
        fs::write(root.join("src/new.ts"), "never indexed").unwrap();
        fs::write(root.join("src/app.py"), "app").unwrap();
        fs::write(root.join("src/handler.py"), "modified").unwrap();
        let route = "export function GET() {}\nexport function POST() {}";
        fs::create_dir_all(root.join("app/health")).unwrap();
        fs::write(root.join("package.json"), r#"{"dependencies":{"next":"*"}}"#).unwrap();
        fs::write(root.join("app/health/route.ts"), route).unwrap();
        let db = Connection::open(root.join(".codegraph/codegraph.db")).unwrap();
        db.execute_batch(&format!(
            "CREATE TABLE files (path TEXT PRIMARY KEY, content_hash TEXT NOT NULL);
             CREATE TABLE nodes (id TEXT PRIMARY KEY, kind TEXT, name TEXT, qualified_name TEXT, file_path TEXT);
             CREATE TABLE edges (source TEXT, target TEXT, kind TEXT);
             INSERT INTO files VALUES ('src/a.controller.ts', '{}'), ('src/b.controller.ts', 'old');
             INSERT INTO nodes VALUES
               ('r1', 'route', 'GET /a/:id', 'GET:/a/:id', 'src/a.controller.ts'),
               ('m1', 'method', 'find', 'AController::find', 'src/a.controller.ts'),
               ('r3', 'route', 'GET /app', 'GET:/app', 'src/app.py'),
               ('m3', 'function', 'old', 'old', 'src/handler.py'),
               ('r4', 'route', 'GET /old', 'GET:/old', 'src/handler.py'),
               ('r5', 'route', 'GET /health', 'GET:/health', 'app/health/route.ts'),
               ('r6', 'route', 'WEBSOCKET /feed', 'WS:/feed', 'src/a.controller.ts'),
               ('m5', 'function', 'check', 'check', 'app/health/route.ts'),
               ('r2', 'route', 'POST /b', 'POST:/b', 'src/b.controller.ts');
             INSERT INTO files VALUES ('src/app.py', '{}'), ('src/handler.py', 'old');
             INSERT INTO files VALUES ('app/health/route.ts', '{}');
             INSERT INTO edges VALUES ('r1', 'm1', 'references'), ('r3', 'm3', 'references'), ('r5', 'm5', 'references'),
             ('m1', 'm5', 'calls'), ('m1', 'm3', 'calls');",
            sha256(b"indexed"), sha256(b"app"), sha256(route.as_bytes())
        ))
        .unwrap();
        drop(db);

        let project = Project::load(root).unwrap();
        let index = load(root, &project).unwrap().unwrap();
        assert_eq!(index.dependencies, vec![("src/a.controller.ts".into(), "app/health/route.ts".into(), Relation::Call)]);
        assert_eq!(index.stale.iter().map(String::as_str).collect::<Vec<_>>(), ["src/b.controller.ts", "src/handler.py", "src/new.ts"]);
        assert_eq!(index.routes.len(), 4);
        assert_eq!(index.routes[3].protocol.as_deref(), Some("ws"));
        assert!(!index.routes[3].http_target());
        assert_eq!(index.routes[1].path, "/app");
        assert!(index.routes[1].handler.is_empty());
        assert_eq!(index.routes[0].key(), "GET /a/:id");
        assert_eq!(index.routes[0].handler, "AController.find");

        // A scan reads only its own declarations. The index is a lookup for
        // the AI-Assisted Scan.
        let model = crate::map::build(root).unwrap();
        let health: Vec<_> = model.routes.iter().filter(|r| r.path == "/health")
            .map(|r| (r.method.as_str(), r.source.as_str())).collect();
        assert_eq!(health, [("GET", "scan"), ("POST", "scan")]);
        assert!(model.stale.is_empty() && !model.sources.contains("codegraph"));
    }
}
