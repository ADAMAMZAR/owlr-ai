//! Which databases a project talks to, from its dependencies, clients and
//! containers. Connection arguments and URLs are never retained: only the
//! name of the database and the line that gives it away.
use super::{js::{Kind, Scripts}, model::Model, python::Unit, scan::Project};
use regex_lite::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, sync::LazyLock};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
pub struct Evidence {
    store: String,
    /// `dependency`, `client`, `factory`, `schema`, `url` or `service`.
    kind: String,
    file: String,
    line: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl Evidence {
    pub(super) fn store(&self) -> &str {
        &self.store
    }
    fn new(store: &str, kind: &str, file: &str, line: usize) -> Self {
        Self { store: store.into(), kind: kind.into(), file: file.into(), line, name: None }
    }
}

/// Databases that a `.sql` file or a relational mapper can describe.
const RELATIONAL: &[&str] = &["PostgreSQL", "MySQL", "MariaDB", "SQLite", "SQL Server", "Oracle", "CockroachDB"];

/// A package on npm.
pub(super) fn npm(package: &str) -> Option<&'static str> {
    super::catalog::database(super::catalog::Ecosystem::Npm, package)
}

/// A package on PyPI, in any case and with dashes or underscores.
fn pypi(package: &str) -> Option<&'static str> {
    super::catalog::database(super::catalog::Ecosystem::PyPI, package)
}

/// A container image, without registry and tag.
pub(super) fn image(name: &str) -> Option<&'static str> {
    super::catalog::image(name)
}

/// The database in front of `://`, with or without a driver: `mysql+pymysql`.
fn scheme(text: &str) -> Option<&'static str> {
    let (scheme, _) = text.get(..text.len().min(40)).or_else(|| text.get(..text.char_indices().nth(30)?.0))?.split_once("://")?;
    Some(match scheme.split('+').next()? {
        "postgres" | "postgresql" => "PostgreSQL",
        "mysql" => "MySQL",
        "mariadb" => "MariaDB",
        "sqlite" => "SQLite",
        "mssql" => "SQL Server",
        "oracle" => "Oracle",
        "cockroachdb" => "CockroachDB",
        "mongodb" => "MongoDB",
        "redis" | "rediss" => "Redis",
        "valkey" | "valkeys" => "Valkey",
        _ => return None,
    })
}

/// The driver names of TypeORM, Sequelize, Knex and Drizzle.
fn driver(name: &str) -> Option<&'static str> {
    Some(match name {
        "postgres" | "postgresql" | "pg" | "aurora-postgres" => "PostgreSQL",
        "mysql" | "mysql2" | "aurora-mysql" => "MySQL",
        "mariadb" => "MariaDB",
        "sqlite" | "sqlite3" | "better-sqlite3" | "sqljs" | "turso" | "expo" => "SQLite",
        "mssql" | "tedious" => "SQL Server",
        "oracle" | "oracledb" => "Oracle",
        "cockroachdb" => "CockroachDB",
        "mongodb" => "MongoDB",
        _ => return None,
    })
}

pub(super) fn constructor(unit: &Unit, name: &str) -> Option<&'static str> {
    let (prefix, rest) = name.split_once('.').unwrap_or((name, ""));
    let (module, member) = unit.imports.get(prefix)?;
    let qualified = [module.as_str(), member, rest]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(".");
    Some(match qualified.as_str() {
        "cassandra.cluster.Cluster" => "Cassandra",
        "pymongo.MongoClient" | "pymongo.AsyncMongoClient" | "motor.motor_asyncio.AsyncIOMotorClient" | "mongoengine.connect" => "MongoDB",
        "redis.Redis" | "redis.StrictRedis" | "redis.from_url" | "redis.Redis.from_url" | "redis.asyncio.Redis" | "redis.asyncio.from_url"
        | "redis.asyncio.Redis.from_url" | "redis.cluster.RedisCluster" | "aioredis.from_url" | "aioredis.create_redis_pool" => "Redis",
        "valkey.Valkey" | "valkey.from_url" | "valkey.asyncio.Valkey" | "valkey.asyncio.from_url" => "Valkey",
        "psycopg2.connect" | "psycopg.connect" | "psycopg.AsyncConnection.connect" | "asyncpg.connect" | "asyncpg.create_pool" => "PostgreSQL",
        "pymysql.connect" | "MySQLdb.connect" | "mysql.connector.connect" | "aiomysql.connect" | "aiomysql.create_pool" => "MySQL",
        "mariadb.connect" => "MariaDB",
        "sqlite3.connect" | "aiosqlite.connect" => "SQLite",
        "pymssql.connect" => "SQL Server",
        "oracledb.connect" | "cx_Oracle.connect" => "Oracle",
        "elasticsearch.Elasticsearch" | "elasticsearch.AsyncElasticsearch" => "Elasticsearch",
        "opensearchpy.OpenSearch" => "OpenSearch",
        "neo4j.GraphDatabase.driver" | "neo4j.AsyncGraphDatabase.driver" => "Neo4j",
        "clickhouse_connect.get_client" | "clickhouse_driver.Client" => "ClickHouse",
        "pymemcache.client.base.Client" | "pymemcache.Client" => "Memcached",
        "influxdb_client.InfluxDBClient" => "InfluxDB",
        "qdrant_client.QdrantClient" => "Qdrant",
        "google.cloud.firestore.Client" => "Firestore",
        "supabase.create_client" => "Supabase",
        "duckdb.connect" => "DuckDB",
        _ => return None,
    })
}

/// The database of a Python string that holds a connection URL.
pub(super) fn url(literal: &str) -> Option<&'static str> {
    scheme(literal.trim_start_matches(|c: char| c.is_ascii_alphabetic()).trim_start_matches(['"', '\'']))
}

/// Facts about a manifest that do not need its text later.
pub(super) fn manifest(name: &str, body: &str) -> Vec<(usize, &'static str, &'static str)> {
    let mut found = Vec::new();
    if name == "package.json" {
        let Ok(doc) = serde_json::from_str::<serde_json::Value>(body) else { return found };
        for package in doc["dependencies"].as_object().into_iter().flat_map(|d| d.keys()) {
            if let Some(store) = npm(package) {
                let key = format!("\"{package}\"");
                let line = body.lines().position(|line| line.contains(&key)).map_or(1, |i| i + 1);
                found.push((line, store, "dependency"));
            }
        }
    } else if name.contains("compose") {
        for (i, line) in body.lines().enumerate() {
            let Some(value) = line.trim().strip_prefix("image:") else { continue };
            let value = value.trim().trim_matches(['"', '\'']);
            let value = value.split('@').next().unwrap_or(value);
            let start = value.rfind('/').map_or(0, |at| at + 1);
            let name = value[start..].split_once(':').map_or(value, |(leaf, _)| &value[..start + leaf.len()]);
            found.extend(image(name).map(|store| (i + 1, store, "service")));
        }
    }
    found
}

static TABLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)^\s*create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z_]\w*(?:\.[a-z_]\w*)?)\s*\(",
    )
    .unwrap()
});
static DEP: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)^(?:["']?)([a-z][a-z0-9._-]*)(?:[ "'=<>~!\[;]|$)"#).unwrap());

/// Everything a project says about its databases, sorted.
pub(super) fn collect(project: &Project, scripts: &Scripts) -> Vec<Evidence> {
    let mut found = Vec::new();
    let test = |file: &str| project.roles.get(file) == Some(&super::classify::Role::Test);
    for (file, unit) in &project.python {
        found.extend(unit.store_calls.iter().map(|&(line, store)| Evidence::new(store, "client", file, line)));
        if !test(file) {
            found.extend(unit.store_urls.iter().map(|&(line, store)| Evidence::new(store, "url", file, line)));
        }
        for &(line, store, ref name) in &unit.review.stores {
            found.push(Evidence { name: Some(name.clone()), ..Evidence::new(store, "factory", file, line) });
        }
    }
    for (file, facts) in &project.stores {
        found.extend(facts.iter().map(|&(line, store, kind)| Evidence::new(store, kind, file, line)));
    }
    scripted(scripts, &mut found);
    for (file, text) in &project.texts {
        if file.ends_with(".cql") {
            tables(file, text, &mut found);
        } else if file.ends_with("requirements.txt") || file.ends_with("pyproject.toml") {
            requirements(file, text, &mut found);
        }
    }
    found.sort();
    found.dedup();
    found
}

pub(super) fn scan(project: &Project, model: &mut Model) {
    for (file, unit) in &project.python {
        let stores = unit.store_calls.iter().map(|c| c.1).chain(unit.review.stores.iter().map(|s| s.1));
        for store in stores {
            model.resources.entry(file.clone()).or_default().insert(store.into());
        }
    }
}

/// Clients, connection settings and URLs in JavaScript and TypeScript.
fn scripted(scripts: &Scripts, found: &mut Vec<Evidence>) {
    const FACTORIES: &[&str] = &[
        "connect", "createClient", "createPool", "createConnection", "createCluster", "createPoolCluster", "getConnection", "driver",
        "initializeFirestore", "getFirestore",
    ];
    const URLS: &[&str] =
        &["postgres://", "postgresql://", "mysql://", "mongodb://", "mongodb+srv://", "redis://", "rediss://", "valkey://", "mariadb://"];
    for (file, source) in scripts.mentioning(URLS) {
        for token in source.t.iter().filter(|t| matches!(t.kind, Kind::Text | Kind::Template)) {
            found.extend(scheme(token.text).map(|store| Evidence::new(store, "url", file, token.line)));
        }
    }
    // Package names are quoted in imports, so a prefilter on them is precise enough.
    let words: Vec<&str> = super::catalog::database_packages().chain(["firebase/firestore", "firebase-admin/firestore"]).collect();
    for (file, source) in scripts.mentioning(&words) {
        let store = |module: &str| match module {
            "firebase/firestore" | "firebase-admin/firestore" => Some("Firestore"),
            _ => super::scan::package_name(module).and_then(|package| npm(&package)),
        };
        let mut seen = BTreeSet::new();
        for (i, token) in source.t.iter().enumerate() {
            let Some(store) = source.imports.get(token.text).filter(|_| token.kind == Kind::Word).and_then(|(module, _)| store(module)) else {
                continue;
            };
            let created = i > 0 && source.t[i - 1].word("new");
            let mut end = i;
            while source.punct(end + 1, ".") && source.t.get(end + 2).is_some() {
                end += 2;
            }
            let name = match source.imports[token.text].1 {
                // `postgres(url)` is the module itself.
                "default" | "*" if end == i => "connect",
                other if end == i => other,
                _ => source.t[end].text,
            };
            let called = source.punct(end + 1, "(") && FACTORIES.contains(&name);
            if (created || called) && !matches!(name, "Schema" | "ObjectId" | "Types") && seen.insert((store, token.line)) {
                found.push(Evidence::new(store, "client", file, token.line));
            }
        }
        let uses = |names: &[&str]| source.imports.values().any(|(module, _)| names.contains(module));
        let keys: &[&str] = if uses(&["typeorm", "@nestjs/typeorm"]) {
            &["type"]
        } else if uses(&["sequelize", "sequelize-typescript", "drizzle-kit", "@nestjs/sequelize"]) {
            &["dialect"]
        } else if uses(&["knex"]) || file.contains("knexfile") {
            &["client"]
        } else {
            continue;
        };
        for i in 2..source.t.len() {
            let token = &source.t[i];
            if token.kind == Kind::Text && source.punct(i - 1, ":") && keys.contains(&source.t[i - 2].text) {
                found.extend(driver(token.text).map(|store| Evidence::new(store, "client", file, token.line)));
            }
        }
    }
}

fn tables(file: &str, text: &str, found: &mut Vec<Evidence>) {
    let mut in_comment = false;
    let mut statement = String::new();
    let mut start = 1;
    for (i, line) in text.lines().enumerate() {
        let mut code = line.trim();
        if in_comment {
            let Some((_, tail)) = code.split_once("*/") else {
                continue;
            };
            code = tail.trim();
            in_comment = false;
        }
        if let Some((head, tail)) = code.split_once("/*") {
            in_comment = !tail.contains("*/");
            code = head.trim();
        }
        if code.starts_with("--") || code.starts_with("//") || code.is_empty() {
            continue;
        }
        if statement.is_empty() {
            start = i + 1;
        }
        if statement.len() < 512 {
            statement.push_str(code);
            statement.push(' ');
        }
        if code.contains(';') {
            if let Some(cap) = TABLE.captures(&statement) {
                found.push(Evidence { name: Some(cap[1].into()), ..Evidence::new("Cassandra", "schema", file, start) });
            }
            statement.clear();
        }
    }
}

fn requirements(file: &str, text: &str, found: &mut Vec<Evidence>) {
    let mut deps = file.ends_with("requirements.txt");
    let mut section = "";
    for (i, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.starts_with('[') {
            section = line;
            deps = section == "[tool.poetry.dependencies]";
            continue;
        }
        let mut entries = line;
        if section == "[project]"
            && let Some(("dependencies", value)) =
                line.split_once('=').map(|(k, v)| (k.trim(), v.trim()))
        {
            deps = true;
            entries = value.trim_start_matches('[');
        }
        if !deps {
            continue;
        }
        for entry in entries.split(',') {
            let name = DEP.captures(entry.trim()).map(|cap| cap[1].to_ascii_lowercase().replace(['_', '.'], "-"));
            found.extend(name.and_then(|name| pypi(&name)).map(|store| Evidence::new(store, "dependency", file, i + 1)));
        }
        if section == "[project]" && line.contains(']') {
            deps = false;
        }
    }
}

/// The relational database next to a schema file. None when several fit.
pub(super) fn dialect(evidence: &[Evidence], file: &str, sql: Option<&str>) -> Option<String> {
    let relational: Vec<&Evidence> = evidence.iter().filter(|e| RELATIONAL.contains(&e.store.as_str())).collect();
    let single = |found: &mut dyn Iterator<Item = &&Evidence>| {
        let names: BTreeSet<&str> = found.map(|e| e.store.as_str()).collect();
        (names.len(), names.first().map(|n| n.to_string()))
    };
    for dir in super::classify::ancestors(file).skip(1).chain([""]) {
        let near = |e: &&&Evidence| e.kind != "service" && (dir.is_empty() || e.file.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/')));
        match single(&mut relational.iter().filter(near)) {
            (0, _) => continue,
            (1, store) => return store,
            _ => {}
        }
        // A second driver in the same manifest can be there for tests or for
        // an export. One of another package is another database.
        if let (1, Some(store)) = single(&mut relational.iter().filter(near).filter(|e| e.kind != "dependency")) {
            let manifests: BTreeSet<&str> = relational.iter().filter(near).filter(|e| e.store == store).map(|e| e.file.as_str()).collect();
            if relational.iter().filter(near).all(|e| e.store == store || manifests.contains(e.file.as_str())) {
                return Some(store);
            }
        }
        break;
    }
    if let Some(store) = sql.and_then(syntax) {
        return Some(store.to_string());
    }
    if file.split('/').any(|part| part == "supabase") {
        return Some("PostgreSQL".to_string());
    }
    match single(&mut relational.iter().filter(|e| e.kind == "service")) {
        (1, store) => store,
        _ => None,
    }
}

/// Words that only one database understands.
fn syntax(sql: &str) -> Option<&'static str> {
    let text = sql.to_ascii_uppercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if has(&["ENGINE=INNODB", "ENGINE = INNODB", "AUTO_INCREMENT", "UNSIGNED"]) {
        Some("MySQL")
    } else if has(&["AUTOINCREMENT", "WITHOUT ROWID"]) {
        Some("SQLite")
    } else if has(&["NVARCHAR", "IDENTITY(1", "[DBO]", "UNIQUEIDENTIFIER"]) {
        Some("SQL Server")
    } else if has(&["VARCHAR2", "NUMBER("]) {
        Some("Oracle")
    } else if has(&["SERIAL", "JSONB", "TIMESTAMPTZ", "BYTEA", "CREATE EXTENSION", "AS ENUM", "TIMESTAMP WITH TIME ZONE", "PLPGSQL"]) {
        Some("PostgreSQL")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_manifests_and_urls_without_credentials() {
        let body = "services:\n  db:\n    image: \"registry.example:5000/bitnami/postgresql:16@sha256:x\"\n  cache:\n    image: valkey/valkey:8-alpine\n  ms:\n    image: mcr.microsoft.com/mssql/server\n  app:\n    image: example/redis-exporter:1\n";
        assert_eq!(manifest("docker-compose.yml", body), [(3, "PostgreSQL", "service"), (5, "Valkey", "service"), (7, "SQL Server", "service")]);
        let package = "{\n \"dependencies\": {\n  \"pg\": \"8\",\n  \"iovalkey\": \"1\"\n },\n \"devDependencies\": {\"mysql2\":\"3\"}\n}";
        assert_eq!(manifest("package.json", package), [(4, "Valkey", "dependency"), (3, "PostgreSQL", "dependency")]);
        assert_eq!(url("f\"postgresql+asyncpg://me:pw@host/db\""), Some("PostgreSQL"));
        assert_eq!(url("'https://example.com'"), None);
        assert_eq!(url("'è un testo qualunque abbastanza lungo da superare il limite'"), None);
    }

    #[test]
    fn the_closest_single_database_wins() {
        let found = [
            Evidence::new("PostgreSQL", "dependency", "api/package.json", 3),
            Evidence::new("SQLite", "dependency", "api/package.json", 4),
            Evidence::new("PostgreSQL", "client", "api/src/db.ts", 4),
            Evidence::new("MySQL", "dependency", "shop/requirements.txt", 1),
            Evidence::new("Redis", "client", "web/cache.ts", 1),
        ];
        let store = |file: &str, sql: Option<&str>| dialect(&found, file, sql);
        assert_eq!(store("api/src/user.entity.ts", None).as_deref(), Some("PostgreSQL"));
        assert_eq!(store("shop/models.py", None).as_deref(), Some("MySQL"));
        assert_eq!(store("web/schema.sql", None), None);
        assert_eq!(store("web/schema.sql", Some("id INTEGER PRIMARY KEY AUTOINCREMENT")).as_deref(), Some("SQLite"));
    }
}
