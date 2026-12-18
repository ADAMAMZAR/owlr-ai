//! The technologies owlr can recognize, in one table. Scanners, setup
//! candidates and the editor's icons refer to a technology through this
//! table, never through a list of their own. A match is a proposal: the
//! assisted scan confirms or rejects it for each component.

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Category {
    Runtime,
    Framework,
    Orm,
    Database,
    Infrastructure,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Ecosystem {
    Npm,
    PyPI,
    Cargo,
    Go,
    Maven,
    Pub,
}

/// What an application built on a framework usually is. A proposal for the
/// profile, never a decision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Serves {
    Nothing,
    Http,
    Pages,
    Mobile,
    Desktop,
}

#[derive(Debug)]
pub struct Tech {
    pub id: &'static str,
    /// The name snapshots and the editor use. Stable across versions.
    pub label: &'static str,
    pub category: Category,
    pub serves: Serves,
    /// The runtime a server framework implies, by id.
    pub runtime: Option<&'static str>,
    pub npm: &'static [&'static str],
    /// Lowercase, with dashes.
    pub pypi: &'static [&'static str],
    pub cargo: &'static [&'static str],
    /// Module paths. A longer path below one of them also matches (`/v4`).
    pub go: &'static [&'static str],
    /// Maven and Gradle artifact ids.
    pub maven: &'static [&'static str],
    pub pubdev: &'static [&'static str],
    /// Top-level module of a Python import.
    pub python: &'static [&'static str],
    /// Repository names of container images, without registry and tag.
    pub images: &'static [&'static str],
    /// Route declaration styles a component on this technology can use.
    pub styles: &'static [&'static str],
}

const fn tech(id: &'static str, label: &'static str, category: Category) -> Tech {
    Tech {
        id,
        label,
        category,
        serves: Serves::Nothing,
        runtime: None,
        npm: &[],
        pypi: &[],
        cargo: &[],
        go: &[],
        maven: &[],
        pubdev: &[],
        python: &[],
        images: &[],
        styles: &[],
    }
}

use Category::{Database, Framework, Infrastructure, Orm, Runtime};
use Serves::{Desktop, Http, Mobile, Pages};

static TECHS: &[Tech] = &[
    // Runtimes
    Tech { ..tech("node", "Node.js", Runtime) },
    Tech { styles: &["go-http"], ..tech("go", "Go", Runtime) },
    // Frameworks
    Tech { serves: Pages, npm: &["next"], styles: &["next"], ..tech("next", "Next.js", Framework) },
    Tech { serves: Pages, npm: &["react"], ..tech("react", "React", Framework) },
    Tech { serves: Http, runtime: Some("node"), npm: &["@nestjs/core"], styles: &["nest"], ..tech("nestjs", "NestJS", Framework) },
    Tech { serves: Http, runtime: Some("node"), npm: &["express"], styles: &["express"], ..tech("express", "Express", Framework) },
    Tech { serves: Http, runtime: Some("node"), npm: &["fastify"], styles: &["fastify"], ..tech("fastify", "Fastify", Framework) },
    Tech { serves: Http, runtime: Some("node"), npm: &["koa"], styles: &["koa"], ..tech("koa", "Koa", Framework) },
    Tech { serves: Http, npm: &["hono"], styles: &["hono"], ..tech("hono", "Hono", Framework) },
    Tech { serves: Http, pypi: &["fastapi"], python: &["fastapi"], styles: &["fastapi"], ..tech("fastapi", "FastAPI", Framework) },
    Tech { serves: Http, pypi: &["django"], python: &["django"], ..tech("django", "Django", Framework) },
    Tech { serves: Http, pypi: &["flask"], python: &["flask"], ..tech("flask", "Flask", Framework) },
    Tech { serves: Mobile, pubdev: &["flutter"], styles: &["flutter"], ..tech("flutter", "Flutter", Framework) },
    Tech {
        serves: Http,
        maven: &["spring-boot-starter-web", "spring-boot-starter-webflux", "spring-web", "spring-webmvc", "spring-webflux"],
        styles: &["spring"],
        ..tech("spring", "Spring Boot", Framework)
    },
    Tech { serves: Http, runtime: Some("go"), go: &["github.com/gin-gonic/gin"], styles: &["gin"], ..tech("gin", "Gin", Framework) },
    Tech { serves: Http, runtime: Some("go"), go: &["github.com/labstack/echo"], styles: &["echo"], ..tech("echo", "Echo", Framework) },
    Tech { serves: Http, runtime: Some("go"), go: &["github.com/go-chi/chi"], styles: &["chi"], ..tech("chi", "Chi", Framework) },
    Tech { serves: Http, cargo: &["axum"], styles: &["axum"], ..tech("axum", "Axum", Framework) },
    Tech { serves: Http, cargo: &["actix-web"], styles: &["actix"], ..tech("actix", "Actix Web", Framework) },
    Tech { serves: Desktop, cargo: &["tauri"], npm: &["@tauri-apps/api"], ..tech("tauri", "Tauri", Framework) },
    // Infrastructure
    Tech { ..tech("docker", "Docker", Infrastructure) },
    Tech { ..tech("kubernetes", "Kubernetes", Infrastructure) },
    // Mappers. Each also names the database it implies, when only one fits.
    Tech { npm: &["@prisma/client", "prisma"], ..tech("prisma", "Prisma", Orm) },
    Tech { npm: &["typeorm", "@nestjs/typeorm"], ..tech("typeorm", "TypeORM", Orm) },
    Tech { npm: &["drizzle-orm"], ..tech("drizzle", "Drizzle", Orm) },
    Tech { npm: &["sequelize", "sequelize-typescript", "@nestjs/sequelize"], ..tech("sequelize", "Sequelize", Orm) },
    Tech { npm: &["knex"], ..tech("knex", "Knex", Orm) },
    Tech { npm: &["@mikro-orm/core"], ..tech("mikro-orm", "MikroORM", Orm) },
    Tech { npm: &["mongoose", "@nestjs/mongoose", "@typegoose/typegoose"], ..tech("mongoose", "Mongoose", Orm) },
    Tech { pypi: &["sqlalchemy", "flask-sqlalchemy", "sqlmodel"], python: &["sqlalchemy", "sqlmodel"], ..tech("sqlalchemy", "SQLAlchemy", Orm) },
    // Databases. Labels are the store names of `owlr map` snapshots.
    Tech {
        npm: &["pg", "pg-promise", "postgres", "@neondatabase/serverless", "@vercel/postgres", "@electric-sql/pglite"],
        pypi: &["psycopg", "psycopg2", "psycopg2-binary", "asyncpg", "pg8000"],
        images: &["postgres", "postgresql", "postgis", "timescaledb", "timescaledb-ha", "pgvector"],
        ..tech("postgresql", "PostgreSQL", Database)
    },
    Tech {
        npm: &["mysql", "mysql2", "@planetscale/database"],
        pypi: &["pymysql", "mysqlclient", "aiomysql", "asyncmy", "mysql-connector-python"],
        images: &["mysql", "mysql-server"],
        ..tech("mysql", "MySQL", Database)
    },
    Tech { npm: &["mariadb"], pypi: &["mariadb"], images: &["mariadb"], ..tech("mariadb", "MariaDB", Database) },
    Tech {
        npm: &["sqlite", "sqlite3", "better-sqlite3", "@libsql/client", "expo-sqlite"],
        pypi: &["aiosqlite"],
        ..tech("sqlite", "SQLite", Database)
    },
    Tech { npm: &["mssql", "tedious"], pypi: &["pymssql"], ..tech("sqlserver", "SQL Server", Database) },
    Tech { npm: &["oracledb"], pypi: &["oracledb", "cx-oracle"], ..tech("oracle", "Oracle", Database) },
    Tech { images: &["cockroach"], ..tech("cockroachdb", "CockroachDB", Database) },
    Tech {
        npm: &["mongodb", "mongoose", "@nestjs/mongoose", "@typegoose/typegoose"],
        pypi: &["pymongo", "motor", "mongoengine"],
        images: &["mongo", "mongodb", "mongodb-community-server", "mongodb-enterprise-server", "mongodb-atlas-local"],
        ..tech("mongodb", "MongoDB", Database)
    },
    Tech {
        npm: &["redis", "@redis/client", "ioredis", "@upstash/redis", "@nestjs-modules/ioredis", "connect-redis"],
        pypi: &["redis", "aioredis"],
        images: &["redis", "redis-stack", "redis-stack-server"],
        ..tech("redis", "Redis", Database)
    },
    Tech {
        npm: &["iovalkey", "@valkey/valkey-glide", "@valkey/client"],
        pypi: &["valkey", "valkey-glide"],
        images: &["valkey"],
        ..tech("valkey", "Valkey", Database)
    },
    Tech { npm: &["cassandra-driver"], pypi: &["cassandra-driver", "scylla-driver"], images: &["cassandra"], ..tech("cassandra", "Cassandra", Database) },
    Tech { images: &["scylla"], ..tech("scylladb", "ScyllaDB", Database) },
    Tech { npm: &["memcached", "memjs"], pypi: &["pymemcache", "python-memcached", "pylibmc"], images: &["memcached"], ..tech("memcached", "Memcached", Database) },
    Tech { npm: &["@elastic/elasticsearch"], pypi: &["elasticsearch"], images: &["elasticsearch"], ..tech("elasticsearch", "Elasticsearch", Database) },
    Tech { npm: &["@opensearch-project/opensearch"], pypi: &["opensearch-py"], images: &["opensearch"], ..tech("opensearch", "OpenSearch", Database) },
    Tech { npm: &["neo4j-driver"], pypi: &["neo4j"], images: &["neo4j"], ..tech("neo4j", "Neo4j", Database) },
    Tech { npm: &["@aws-sdk/client-dynamodb", "@aws-sdk/lib-dynamodb", "dynamoose"], images: &["dynamodb-local"], ..tech("dynamodb", "DynamoDB", Database) },
    Tech { npm: &["@google-cloud/firestore"], pypi: &["google-cloud-firestore"], ..tech("firestore", "Firestore", Database) },
    Tech { npm: &["@supabase/supabase-js", "@supabase/ssr"], pypi: &["supabase"], ..tech("supabase", "Supabase", Database) },
    Tech { npm: &["@clickhouse/client"], pypi: &["clickhouse-connect", "clickhouse-driver"], images: &["clickhouse", "clickhouse-server"], ..tech("clickhouse", "ClickHouse", Database) },
    Tech { npm: &["@influxdata/influxdb-client"], pypi: &["influxdb-client"], images: &["influxdb"], ..tech("influxdb", "InfluxDB", Database) },
    Tech { npm: &["nano"], images: &["couchdb"], ..tech("couchdb", "CouchDB", Database) },
    Tech { npm: &["couchbase"], pypi: &["couchbase"], images: &["couchbase"], ..tech("couchbase", "Couchbase", Database) },
    Tech { npm: &["duckdb", "@duckdb/node-api"], pypi: &["duckdb"], ..tech("duckdb", "DuckDB", Database) },
    Tech { npm: &["@qdrant/js-client-rest"], pypi: &["qdrant-client"], images: &["qdrant"], ..tech("qdrant", "Qdrant", Database) },
    Tech { npm: &["@zilliz/milvus2-sdk-node"], pypi: &["pymilvus"], images: &["milvus"], ..tech("milvus", "Milvus", Database) },
];

pub fn by_id(id: &str) -> Option<&'static Tech> {
    TECHS.iter().find(|t| t.id == id)
}

pub fn by_label(label: &str) -> Option<&'static Tech> {
    TECHS.iter().find(|t| t.label == label)
}

/// The id of a route style's technology, for styles that more than one
/// technology could declare the first one wins.
pub fn style_owner(style: &str) -> Option<&'static Tech> {
    TECHS.iter().find(|t| t.styles.contains(&style))
}

pub fn styles() -> impl Iterator<Item = &'static str> {
    TECHS.iter().flat_map(|t| t.styles.iter().copied())
}

impl Tech {
    /// Whether the map shows it as a technology. Stores and ORMs have their
    /// own views.
    pub fn shown(&self) -> bool {
        matches!(self.category, Runtime | Framework | Infrastructure)
    }
}

/// Technologies a component can have, for the assisted scan's verdicts.
pub fn stack() -> impl Iterator<Item = &'static Tech> {
    TECHS.iter().filter(|t| t.shown())
}

fn normalized_pypi(name: &str) -> String {
    name.to_ascii_lowercase().replace(['_', '.'], "-")
}

/// Every technology a dependency proposes, in table order.
pub fn packages(ecosystem: Ecosystem, name: &str) -> impl Iterator<Item = &'static Tech> + '_ {
    let pypi = (ecosystem == Ecosystem::PyPI).then(|| normalized_pypi(name));
    TECHS.iter().filter(move |t| match ecosystem {
        Ecosystem::Npm => t.npm.contains(&name),
        Ecosystem::PyPI => pypi.as_deref().is_some_and(|n| t.pypi.contains(&n)),
        Ecosystem::Cargo => t.cargo.contains(&name),
        Ecosystem::Go => t.go.iter().any(|m| name == *m || name.strip_prefix(m).is_some_and(|rest| rest.starts_with('/'))),
        Ecosystem::Maven => t.maven.contains(&name),
        Ecosystem::Pub => t.pubdev.contains(&name),
    })
}

/// The database a client package talks to.
pub fn database(ecosystem: Ecosystem, name: &str) -> Option<&'static str> {
    packages(ecosystem, name).find(|t| t.category == Database).map(|t| t.label)
}

/// A package whose import means "this module talks to a database".
pub fn database_client(npm: &str) -> bool {
    packages(Ecosystem::Npm, npm).any(|t| matches!(t.category, Database | Orm))
}

/// The database a container image runs. `name` has no registry or tag.
pub fn image(name: &str) -> Option<&'static str> {
    let leaf = name.rsplit('/').next()?;
    if leaf == "server" && name.contains("mssql") {
        return Some("SQL Server");
    }
    TECHS.iter().find(|t| t.category == Database && t.images.contains(&leaf)).map(|t| t.label)
}

/// The technology a Python import's top-level module names.
pub fn python_import(module: &str) -> Option<&'static Tech> {
    TECHS.iter().find(|t| t.python.contains(&module))
}

/// The npm packages that name a database or a mapper, for a cheap prefilter.
pub fn database_packages() -> impl Iterator<Item = &'static str> {
    TECHS.iter().filter(|t| matches!(t.category, Database | Orm)).flat_map(|t| t.npm.iter().copied())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    const BRANDS: &str = include_str!("../../vscode/media/map-brands.js");
    const TOPOLOGY: &str = include_str!("../../vscode/src/map-topology.ts");
    /// Marks Simple Icons does not have. The editor draws a generic icon.
    const GENERIC: &[&str] = &["Axum", "Actix Web", "Echo", "Chi", "Tauri", "Drizzle", "Knex", "MikroORM", "SQLAlchemy",
        "Sequelize", "TypeORM", "Prisma", "Mongoose", "SQL Server", "Oracle", "Valkey", "Memcached"];

    #[test]
    fn ids_and_labels_are_unique_and_references_resolve() {
        let ids: BTreeSet<_> = TECHS.iter().map(|t| t.id).collect();
        let labels: BTreeSet<_> = TECHS.iter().map(|t| t.label).collect();
        assert_eq!(ids.len(), TECHS.len());
        assert_eq!(labels.len(), TECHS.len());
        for t in TECHS {
            assert!(t.runtime.is_none_or(|r| by_id(r).is_some_and(|r| r.category == Runtime)), "{}", t.id);
        }
        let styles: Vec<_> = styles().collect();
        assert_eq!(styles.iter().collect::<BTreeSet<_>>().len(), styles.len(), "a style has one owner");
    }

    #[test]
    fn every_framework_and_database_has_an_icon_or_is_generic() {
        for t in TECHS.iter().filter(|t| !matches!(t.category, Orm)) {
            let key = format!("\"{}\":", t.label);
            assert!(BRANDS.contains(&key) || GENERIC.contains(&t.label), "{} needs an icon in map-brands.js", t.label);
        }
        for label in GENERIC {
            assert!(by_label(label).is_some(), "{label}");
        }
    }

    #[test]
    fn the_editor_prefers_every_framework_over_its_runtime() {
        let start = TOPOLOGY.find("const priority = [").expect("priority list");
        let list = &TOPOLOGY[start..start + TOPOLOGY[start..].find(']').unwrap()];
        let position = |label: &str| list.find(&format!("\"{label}\"")).unwrap_or_else(|| panic!("{label} missing from priority"));
        for t in TECHS.iter().filter(|t| matches!(t.category, Framework | Runtime | Infrastructure)) {
            let at = position(t.label);
            if let Some(runtime) = t.runtime {
                assert!(at < position(by_id(runtime).unwrap().label), "{} before its runtime", t.label);
            }
        }
    }

    #[test]
    fn packages_match_by_ecosystem() {
        assert_eq!(database(Ecosystem::Npm, "mongoose"), Some("MongoDB"));
        assert_eq!(database(Ecosystem::PyPI, "Psycopg2_Binary"), Some("PostgreSQL"));
        assert!(packages(Ecosystem::Go, "github.com/labstack/echo/v4").any(|t| t.id == "echo"));
        assert!(packages(Ecosystem::Go, "github.com/labstack/echoes").next().is_none());
        assert!(database_client("@prisma/client") && database_client("pg") && !database_client("react"));
        assert_eq!(image("mcr.microsoft.com/mssql/server"), Some("SQL Server"));
        assert_eq!(image("library/postgres"), Some("PostgreSQL"));
        assert_eq!(python_import("fastapi").map(|t| t.label), Some("FastAPI"));
    }
}
