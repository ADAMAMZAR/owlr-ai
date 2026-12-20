use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn initialized(root: &Path) {
    let path = root.join(".owlr/project.json");
    if path.exists() { return; }
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, r#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[]}}"#).unwrap();
}

fn map(dir: &Path, args: &[&str]) -> Vec<u8> {
    match args.first().copied() {
        Some("diff") => {}
        Some("project") => initialized(&dir.join("project")),
        _ => initialized(dir),
    }
    let output = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .current_dir(dir)
        .arg("map")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "owlr map {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn an_optional_index_never_changes_a_scan() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    initialized(root);
    fs::create_dir(root.join(".codegraph")).unwrap();
    fs::write(root.join(".codegraph/codegraph.db"), b"broken index").unwrap();
    fs::write(
        root.join("package.json"),
        r#"{"dependencies":{"next":"*"}}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("app/health")).unwrap();
    fs::write(root.join("app/health/route.ts"), "export function GET() {}").unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .current_dir(root)
        .arg("map")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let model: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(model["routes"][0]["path"], "/health");
    assert_eq!(model["sources"], json!(["route-scan"]));
    // Indexes are lookups for the AI-Assisted Scan. A scan never opens them.
    assert!(!String::from_utf8_lossy(&output.stderr).to_lowercase().contains("codegraph"));
    assert!(model.get("stale").is_none_or(|s| s.as_array().is_some_and(Vec::is_empty)));
    assert_eq!(
        fs::read(root.join(".codegraph/codegraph.db")).unwrap(),
        b"broken index"
    );
}

#[test]
fn inventory_covers_mixed_sources_without_guessing_dependencies() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    for name in [
        "app/lib/main.dart",
        "api/main.py",
        "src/lib.rs",
        "workflows/order.bpmn",
        "tools/example.unknown",
    ] {
        let file = root.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "sample").unwrap();
    }
    for dir in [".git", "build", "node_modules", "target"] {
        fs::create_dir(root.join(dir)).unwrap();
        fs::write(root.join(dir).join("ignored.rs"), "").unwrap();
    }
    let snapshot = map(root, &[]);
    assert_eq!(snapshot, map(root, &[]));
    let model: Value = serde_json::from_slice(&snapshot).unwrap();
    assert_eq!(model["version"], 1);
    assert_eq!(model["files"].as_object().unwrap().len(), 5);
    for (file, module) in model["files"].as_object().unwrap() {
        assert!(root.join(file).is_file());
        assert_eq!(model["modules"][module.as_str().unwrap()], json!([]));
    }
}

#[test]
fn inventory_ids_are_relative_typed_and_independent_of_size_or_discovery_order() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::create_dir_all(root.join("a/b")).unwrap();
    fs::create_dir(root.join("a_b")).unwrap();
    fs::create_dir(root.join("empty")).unwrap();
    fs::write(root.join(".env"), "hidden").unwrap();
    fs::write(root.join("a/b/main.py"), "pass").unwrap();
    fs::write(root.join("a_b/main.py"), "").unwrap();
    fs::write(root.join("unknown.xyz"), [0xff]).unwrap();
    let inventory = || map(root, &["--format", "inventory"]);
    let first = inventory();
    assert_eq!(first, inventory());
    let tree: Value = serde_json::from_slice(&first).unwrap();
    let nodes = tree["nodes"].as_array().unwrap();
    let ids: std::collections::BTreeSet<_> =
        nodes.iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert_eq!(ids.len(), nodes.len());
    assert!(ids.contains("directory:empty"));
    assert!(ids.contains("file:a_b/main.py"));
    assert!(!ids.contains("file:.env"));
    for node in nodes.iter().skip(1) {
        assert!(ids.contains(node["parent"].as_str().unwrap()));
        assert!(!Path::new(node["path"].as_str().unwrap()).is_absolute());
    }
    let file = nodes
        .iter()
        .find(|n| n["id"] == "file:a/b/main.py")
        .unwrap();
    assert_eq!(file["parent"], "directory:a/b");
    assert_eq!(file["language"], "python");
    assert_eq!(file["bytes"], 4);
    fs::write(root.join("a/b/main.py"), "pass\n").unwrap();
    let updated: Value = serde_json::from_slice(&inventory()).unwrap();
    assert!(
        updated["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == file["id"] && n["bytes"] == 5)
    );
}

#[test]
fn module_ids_distinguish_source_folders_and_reserved_names_without_dependencies() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path().join("project");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("pyproject.toml"), "").unwrap();
    map(work.path(), &["project", "--out", "empty.json"]);
    for dir in ["src/items", "items", "database", "(root)", "api (HTTP)", ""] {
        fs::create_dir_all(root.join(dir)).unwrap();
        fs::write(root.join(dir).join("main.py"), "").unwrap();
    }
    let snapshot = map(&root, &[]);
    let model: Value = serde_json::from_slice(&snapshot).unwrap();
    let modules = model["modules"].as_object().unwrap();
    assert_eq!(modules.len(), 6);
    assert!(modules.contains_key("src/items") && modules.contains_key("items"));
    assert!(!modules.contains_key("database"));
    assert!(!modules.keys().any(|id| id.ends_with(" (HTTP)")));
    fs::write(work.path().join("full.json"), snapshot).unwrap();
    let diff = |a, b| String::from_utf8(map(work.path(), &["diff", a, b])).unwrap();
    assert!(diff("empty.json", "full.json").contains("Summary: +6 modules"));
    assert!(diff("full.json", "empty.json").contains("Summary: -6 modules"));
}

#[test]
fn identical_endpoints_in_distinct_packages_survive_mapping_and_diff() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path().join("project");
    for dir in ["east/api", "west/api"] {
        let package = root.join(dir);
        fs::create_dir_all(package.join("app/health")).unwrap();
        fs::write(
            package.join("package.json"),
            r#"{"dependencies":{"next":"*"}}"#,
        )
        .unwrap();
        fs::write(
            package.join("app/health/route.ts"),
            "export function GET() {}",
        )
        .unwrap();
    }
    fs::write(root.join("client.ts"), "fetch('/health')").unwrap();
    let snapshot = map(&root, &[]);
    let model: Value = serde_json::from_slice(&snapshot).unwrap();
    assert_eq!(model["routes"].as_array().unwrap().len(), 2);
    assert!(model["clientCalls"][0].get("route").is_none());
    assert_eq!(model["modulePackages"]["east/api/app"], "east/api");
    assert_eq!(model["modulePackages"]["west/api/app"], "west/api");
    fs::write(work.path().join("before.json"), snapshot).unwrap();
    fs::remove_file(root.join("east/api/app/health/route.ts")).unwrap();
    map(work.path(), &["project", "--out", "after.json"]);
    let diff: Value = serde_json::from_slice(&map(
        work.path(),
        &["diff", "before.json", "after.json", "--format", "json"],
    ))
    .unwrap();
    assert_eq!(
        diff["removed"]["routes"][0]["file"],
        "east/api/app/health/route.ts"
    );
    assert!(diff["added"].get("routes").is_none());
}

#[test]
fn navigation_and_page_diffs_are_scoped_to_the_rendering_package() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path().join("project");
    for dir in ["east", "west"] {
        let package = root.join(dir);
        fs::create_dir_all(package.join("app/items")).unwrap();
        fs::write(
            package.join("package.json"),
            r#"{"dependencies":{"next":"*"}}"#,
        )
        .unwrap();
        let page = if dir == "east" {
            r#"<a href="/items">Items</a>"#
        } else {
            ""
        };
        fs::write(package.join("app/page.tsx"), page).unwrap();
        fs::write(package.join("app/items/page.tsx"), "").unwrap();
    }
    let snapshot = map(&root, &[]);
    let model: Value = serde_json::from_slice(&snapshot).unwrap();
    assert_eq!(model["pages"].as_array().unwrap().len(), 4);
    assert_eq!(model["navigation"].as_array().unwrap().len(), 1);
    assert_eq!(model["navigation"][0]["package"], "east");
    assert_eq!(model["findings"].as_array().unwrap().len(), 1);
    assert_eq!(model["findings"][0]["subject"], "west/app/items/page.tsx");
    let diagram = map(&root, &["--format", "mermaid", "--view", "pages"]);
    let diagram = String::from_utf8(diagram).unwrap();
    assert!(diagram.contains("east/items") && diagram.contains("west/items"));
    fs::write(work.path().join("before.json"), snapshot).unwrap();
    fs::remove_file(root.join("west/app/items/page.tsx")).unwrap();
    map(work.path(), &["project", "--out", "after.json"]);
    let diff: Value = serde_json::from_slice(&map(
        work.path(),
        &["diff", "before.json", "after.json", "--format", "json"],
    ))
    .unwrap();
    assert_eq!(diff["removed"]["pages"][0]["package"], "west");
    assert!(diff["removed"].get("navigation").is_none());
}

#[test]
fn maps_pages_navigation_and_api_calls() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("package.json"),
        r#"{"dependencies":{"next":"*"}}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("app/items")).unwrap();
    fs::create_dir_all(root.join("app/api/items/[id]")).unwrap();
    fs::write(
        root.join("app/page.tsx"),
        r#"export default () => <a href="/items">Items</a>;"#,
    )
    .unwrap();
    fs::write(
        root.join("app/items/page.tsx"),
        "export default async function Items() { return fetch('/api/items/42'); }",
    )
    .unwrap();
    fs::write(
        root.join("app/api/items/[id]/route.ts"),
        "export function GET() { return new Response(); }",
    )
    .unwrap();

    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    assert_eq!(
        model["pages"],
        json!([
            {"path": "/", "file": "app/page.tsx"},
            {"path": "/items", "file": "app/items/page.tsx"}
        ])
    );
    assert_eq!(
        model["navigation"],
        json!([{"from": "/", "to": "/items", "via": "app/page.tsx"}])
    );
    assert_eq!(model["routes"][0]["path"], "/api/items/:id");
    assert_eq!(model["clientCalls"][0]["route"], "GET /api/items/:id");
    assert_eq!(model["findings"], json!([]));
}

#[test]
fn pages_differing_only_in_punctuation_get_distinct_mermaid_ids() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("package.json"),
        r#"{"dependencies":{"next":"*"}}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("app/user-settings")).unwrap();
    fs::create_dir_all(root.join("app/user_settings")).unwrap();
    fs::write(
        root.join("app/page.tsx"),
        r#"export default () => <a href="/user-settings">Settings</a>;"#,
    )
    .unwrap();
    fs::write(
        root.join("app/user-settings/page.tsx"),
        "export default () => <p>dash</p>;",
    )
    .unwrap();
    fs::write(
        root.join("app/user_settings/page.tsx"),
        "export default () => <p>under</p>;",
    )
    .unwrap();

    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    assert_eq!(
        model["navigation"],
        json!([{"from": "/", "to": "/user-settings", "via": "app/page.tsx"}])
    );

    let export = || {
        String::from_utf8(map(root, &[".", "--format", "mermaid", "--view", "pages"])).unwrap()
    };
    let first = export();
    assert_eq!(first, export(), "output must be stable");

    let dash = "n__2fuser_2dsettings";
    let under = "n__2fuser_5fsettings";
    assert!(first.contains(&format!("  {dash}[\"/user-settings\"]")), "{first}");
    assert!(first.contains(&format!("  {under}[\"/user_settings\"]")), "{first}");
    assert!(first.contains(&format!("  n__2f --> {dash}\n")), "{first}");
    assert!(!first.contains(&format!("--> {under}")), "{first}");
    // Orphan styling targets the same ids as the node declarations.
    assert!(first.contains(&format!("  style {under} stroke-dasharray")), "{first}");
    assert!(!first.contains(&format!("style {dash} ")), "{first}");

    let all = String::from_utf8(map(root, &[".", "--format", "mermaid"])).unwrap();
    assert!(all.contains(&first), "combined export embeds the pages view");
}

#[test]
fn distinct_tables_get_distinct_mermaid_er_ids() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    let migrations = root.join("migrations");
    fs::create_dir_all(&migrations).unwrap();
    fs::write(
        migrations.join("001.sql"),
        "CREATE TABLE \"order-items\" (id INTEGER PRIMARY KEY, sku TEXT);\n\
         CREATE TABLE n_order_2ditems (\n           id INTEGER PRIMARY KEY,\n           order_item_id INTEGER REFERENCES \"order-items\"(id)\n         );\n\
         CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);",
    )
    .unwrap();

    let export = || {
        String::from_utf8(map(root, &[".", "--format", "mermaid", "--view", "data"])).unwrap()
    };
    let first = export();
    assert_eq!(first, export(), "output must be stable");

    // The hyphenated name is encoded by id(), and a real table whose name
    // already looks like that encoding must not collapse onto it.
    let hyphenated = "n_order_2ditems";
    let lookalike = "n_n_5forder_5f2ditems";
    assert_ne!(hyphenated, lookalike);
    assert!(first.contains(&format!("  {hyphenated} {{")), "{first}");
    assert!(first.contains(&format!("  {lookalike} {{")), "{first}");
    // The foreign key connects the two different entities, in that direction.
    assert!(
        first.contains(&format!("  {lookalike} }}o--|| {hyphenated} : \"order_item_id\"\n")),
        "{first}"
    );
    assert!(!first.contains(&format!("  {hyphenated} }}o--|| {hyphenated} ")), "{first}");
    // Ordinary table names stay readable and unchanged.
    assert!(first.contains("  customers {"), "{first}");

    // The JSON snapshot keeps the real table names.
    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    assert!(model["tables"].get("order-items").is_some(), "{model}");
    assert!(model["tables"].get("n_order_2ditems").is_some(), "{model}");
    assert_eq!(
        model["relations"],
        json!([{"from": "n_order_2ditems.order_item_id", "to": "order-items.id"}])
    );
}

#[test]
fn diffs_migrations_and_ignores_unrelated_sql() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path();
    let migrations = root.join("project/migrations");
    fs::create_dir_all(&migrations).unwrap();
    fs::write(
        migrations.join("001.sql"),
        "CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT);",
    )
    .unwrap();
    map(root, &["project", "--out", "before.json"]);

    fs::write(
        migrations.join("002.sql"),
        "ALTER TABLE items RENAME COLUMN title TO name;
         CREATE TABLE orders (item_id INTEGER REFERENCES items(id));",
    )
    .unwrap();
    fs::write(
        root.join("project/example.sql"),
        "CREATE TABLE example (id INTEGER);",
    )
    .unwrap();
    map(root, &["project", "--out", "after.json"]);

    let output = map(
        root,
        &["diff", "before.json", "after.json", "--format", "json"],
    );
    let diff: Value = serde_json::from_slice(&output).unwrap();
    assert_eq!(
        diff["added"],
        json!({
            "tables": {"orders": ["item_id"]},
            "relations": [{"from": "orders.item_id", "to": "items.id"}]
        })
    );
    assert_eq!(diff["removed"], json!({}));
    assert_eq!(
        diff["changed"]["renamedColumns"],
        json!([{
            "table": "items", "from": "title", "to": "name",
            "evidence": "migrations/002.sql"
        }])
    );
}

#[test]
fn diffs_a_value_added_to_an_existing_enum() {
    let work = tempfile::tempdir().unwrap();
    let root = work.path();
    let migrations = root.join("project/migrations");
    fs::create_dir_all(&migrations).unwrap();
    fs::write(
        migrations.join("001.sql"),
        "CREATE TYPE order_status AS ENUM ('PENDING', 'PAID');",
    )
    .unwrap();
    map(root, &["project", "--out", "before.json"]);

    fs::write(
        migrations.join("002.sql"),
        "ALTER TYPE order_status ADD VALUE 'REFUNDED';",
    )
    .unwrap();
    map(root, &["project", "--out", "after.json"]);

    let output = map(
        root,
        &["diff", "before.json", "after.json", "--format", "json"],
    );
    let diff: Value = serde_json::from_slice(&output).unwrap();
    assert_eq!(
        diff["added"],
        json!({"enumValues": {"order_status": ["REFUNDED"]}})
    );
    assert_eq!(diff["removed"], json!({}));
    assert_eq!(diff["summary"], "+1 enum value");

    let text = String::from_utf8(map(root, &["diff", "before.json", "after.json"])).unwrap();
    assert_eq!(
        text,
        "+ value order_status.REFUNDED\nSummary: +1 enum value\n"
    );
}

#[test]
fn maps_express_and_hono_routes_and_links_client_calls() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("express.js"),
        r#"
const express = require('express');
const app = express();
const users = express.Router();
app.use('/api', users);
app.use('/legacy', users);
users.get('/users/:id', byId);
users.get('/users/me', currentUser);
users.post('/users', auth, createUser);
users.get('/dynamic' + suffix, byId);
users.get('/unsupported/:id?', byId);
const fake = new Map();
fake.get('/bogus', handler);
// users.get('/comment', handler);
const message = "users.get('/string', handler)";
"#,
    )
    .unwrap();
    fs::write(
        root.join("hono.ts"),
        r#"
import { Hono as Server } from 'hono';
const api = new Server<{ Bindings: Record<string, string> }>().basePath('/v2');
const items = new Server().basePath('/items');
items
    .delete(
        '/:id',
        (c) => c.json({})
    );
api.route('/shop', items);
items.get('/late', ping);
api.all('/ping', ping);
const cyclicLeft = new Server();
const cyclicRight = new Server();
cyclicLeft.route('/left', cyclicRight);
cyclicRight.route('/right', cyclicLeft);
cyclicRight.get('/cycle', ping);
const unknown = new Server().basePath(config.prefix);
unknown.get('/unknown', ping);
"#,
    )
    .unwrap();
    fs::write(
        root.join("client.ts"),
        r#"
fetch('/api/users/me');
fetch('/legacy/users/42');
fetch('/api/users', { method: 'POST' });
fetch('/v2/shop/items/11', { method: 'DELETE' });
fetch('/v2/shop/items/late');
fetch('/v2/ping', { method: 'HEAD' });
fetch('/v2/shop/items/11');
"#,
    )
    .unwrap();

    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    let routes = model["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 8, "{routes:?}");
    let linked: Vec<_> = model["clientCalls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|call| call["route"].as_str())
        .collect();
    assert_eq!(
        linked,
        [
            Some("GET /api/users/me"),
            Some("GET /legacy/users/:id"),
            Some("POST /api/users"),
            Some("DELETE /v2/shop/items/:id"),
            None,
            Some("ALL /v2/ping"),
            None,
        ]
    );
}

#[test]
fn hono_mounts_copy_only_routes_registered_at_each_mount() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("server.ts"),
        r#"
import { Hono } from 'hono';
const app = new Hono().basePath('/api');
const middle = new Hono();
const leaf = new Hono();
leaf.get('/early', handler);
app.route('/before-inner', middle);
middle.route('/child', leaf);
leaf.get('/late', handler);
app.route('/first', middle);
middle.route('/child', leaf);
app.route('/second', middle);
"#,
    )
    .unwrap();
    fs::write(
        root.join("client.ts"),
        r#"
fetch('/api/before-inner/child/early');
fetch('/api/first/child/early');
fetch('/api/first/child/late');
fetch('/api/second/child/early');
fetch('/api/second/child/late');
"#,
    )
    .unwrap();

    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    let linked: Vec<_> = model["clientCalls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|call| call["route"].as_str())
        .collect();
    assert_eq!(
        linked,
        [
            None,
            Some("GET /api/first/child/early"),
            None,
            Some("GET /api/second/child/early"),
            Some("GET /api/second/child/late"),
        ]
    );
}

#[test]
fn maps_fastapi_declarations_but_links_only_known_application_paths() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(
        root.join("server.py"),
        r#"
from fastapi import FastAPI, APIRouter as Router
app = FastAPI()
router = Router(prefix="/api")
unmounted = Router(prefix="/unmounted")
dynamic = Router(prefix="/dynamic")
opaque = Router(prefix="/opaque")
parent = Router(prefix="/parent")
child = Router(prefix="/child")

"""
@app.get('/ghost')
def fake(): ...
"""
# @app.get("/comment")
@app.get("/health")
def health(): return True

@router.get('/items/{item_id:int}')
@router.delete('/items/{item_id}')
async def item(item_id: int): return item_id

@router.get('/unsupported/{remaining:path}')
def fallback(remaining: str): return remaining

@unmounted.get('/item')
def unmounted_item(): return True

@dynamic.get('/item')
def dynamic_item(): return True

@opaque.get('/item')
def opaque_item(): return True

@child.get('/detail')
def detail(): return True

app.include_router(
    router, # Compose the application's prefix with the router's prefix.
    prefix="/v1",
)
app.include_router(prefix="/v2", router=router)
parent.include_router(child, prefix="/mount")
app.include_router(parent, prefix="/outer")
app.include_router(dynamic, prefix="/computed".upper())
app.include_router(opaque, **{"prefix": "/opaque-mount"})

@router.get('/late')
def late(): return True
"#,
    )
    .unwrap();
    fs::create_dir(root.join("venv")).unwrap();
    fs::write(
        root.join("venv").join("dependency.py"),
        "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/dependency')\ndef dependency(): ...\n",
    )
    .unwrap();
    fs::write(
        root.join("client.js"),
        "
fetch('/health');
fetch('/v1/api/items/4');
fetch('/v1/api/items/4', { method: 'DELETE' });
fetch('/v2/api/items/4');
fetch('/outer/parent/mount/child/detail');
fetch('/api/items/4');
fetch('/unmounted/item');
fetch('/dynamic/item');
fetch('/COMPUTED/dynamic/item');
fetch('/opaque/item');
fetch('/opaque-mount/opaque/item');
fetch('/v1/api/late');
fetch('/ghost');
fetch('/dependency');
",
    )
    .unwrap();
    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    let routes = model["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 10, "{routes:?}");
    assert!(routes.iter().all(|route| route["file"] == "server.py"));
    for path in [
        "/unmounted/item",
        "/dynamic/item",
        "/opaque/item",
        "/api/late",
    ] {
        assert!(routes.iter().any(|route| route["path"] == path), "{path}");
    }
    let linked: Vec<_> = model["clientCalls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|call| call["route"].as_str())
        .collect();
    assert_eq!(
        linked,
        [
            Some("GET /health"),
            Some("GET /v1/api/items/:item_id"),
            Some("DELETE /v1/api/items/:item_id"),
            Some("GET /v2/api/items/:item_id"),
            Some("GET /outer/parent/mount/child/detail"),
            None,
            None,
            None,
            None,
            None,
            None,
            None, // Registration after include is version-dependent in FastAPI.
            None,
            None,
        ]
    );
}

fn write(root: &Path, files: &[(&str, &str)]) {
    for (path, body) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, body).unwrap();
    }
}

fn route_keys(model: &Value) -> Vec<String> {
    let mut keys: Vec<String> = model["routes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| format!("{} {} {}", r["method"].as_str().unwrap(), r["path"].as_str().unwrap(), r["source"].as_str().unwrap()))
        .collect();
    keys.sort();
    keys
}

#[test]
fn confirmed_router_styles_follow_mounts_across_files_and_unconfirmed_ones_stay_silent() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    write(root, &[
        ("api/package.json", r#"{"dependencies":{"express":"^4"}}"#),
        ("api/src/app.ts", "import express from 'express';\nimport users from './routes/users';\nconst app = express();\napp.use('/api/v1', users);\napp.get('/health', (_req, res) => res.send('ok'));\nexport default app;\n"),
        ("api/src/routes/users.ts", "import { Router } from 'express';\nimport { list, show } from '../users';\nconst router = Router();\nrouter.get('/users', list);\nrouter.get('/users/:id', show);\nexport default router;\n"),
        ("api/src/client.ts", "import axios from 'axios';\nexport const load = () => axios.get('/users');\n"),
        ("nest/package.json", r#"{"dependencies":{"@nestjs/core":"^10","@nestjs/common":"^10"}}"#),
        ("nest/src/paths.ts", "export const ROUTES = { ORDERS: 'orders' } as const;\n"),
        ("nest/src/orders.controller.ts", "import { Controller, Get } from '@nestjs/common';\nimport { ROUTES } from './paths';\n@Controller(ROUTES.ORDERS)\nexport class OrdersController {\n  @Get(\n    ':id',\n  )\n  one() {}\n}\n"),
    ]);
    // Before a version 2 review, only the styles read before reviews apply.
    let model: Value = serde_json::from_slice(&map(root, &[])).unwrap();
    assert_eq!(route_keys(&model), ["GET /orders/:id scan"]);
    assert_eq!(model["technologies"]["api"], json!(["Express", "Node.js"]));
    assert_eq!(model["technologies"]["nest"], json!(["NestJS", "Node.js"]));
    // The review confirms Express for the API and rejects NestJS elsewhere.
    fs::write(root.join(".owlr/project.json"), json!({"version":1,"assisted":{"version":2,"components":[],"httpClients":[],
        "technologies":{"api":["express","node"],"nest":["nestjs","node"]},
        "routeStyles":{"api":["express"],"nest":["nest"]},"reviewed":[]}}).to_string()).unwrap();
    let model: Value = serde_json::from_slice(&map(root, &[])).unwrap();
    assert_eq!(route_keys(&model), [
        "GET /api/v1/users express",
        "GET /api/v1/users/:id express",
        "GET /health express",
        "GET /orders/:id scan",
    ]);
    assert!(model["sources"].as_array().unwrap().contains(&json!("express")));
    // Nothing was reviewed yet, so every directory is reported.
    let kinds: Vec<_> = model["anomalies"].as_array().unwrap().iter().map(|a| a["kind"].as_str().unwrap()).collect();
    assert!(kinds.contains(&"new-component") && kinds.contains(&"new-route-style"));
    fs::write(root.join(".owlr/project.json"), json!({"version":1,"assisted":{"version":2,"components":[],"httpClients":[],
        "routeStyles":{"api":[]},"reviewed":[]}}).to_string()).unwrap();
    let model: Value = serde_json::from_slice(&map(root, &[])).unwrap();
    assert_eq!(route_keys(&model), ["GET /orders/:id scan"]);
}

#[test]
fn unknown_formats_and_views_are_rejected_before_a_scan() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::write(root.join("main.py"), "print('hello')\n").unwrap();
    fs::write(root.join("kept.txt"), "previous output").unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_owlr")).current_dir(root).arg("map").args(args).output().unwrap()
    };

    // The folder has no assisted setup. A typo is reported before that check
    // and before the inventory is written.
    for (args, message) in [
        (&["--format", "jsoon"][..], "unknown format jsoon: expected json, mermaid, inventory"),
        (&["--format", "inventory", "--view", "banana"], "unknown view banana: expected all, architecture, data, pages"),
        (&["--view", "banana"], "unknown view banana: expected all, architecture, data, pages"),
        (&["--format", "mermaid", "--view", "banana"], "unknown view banana: expected all, architecture, data, pages"),
        (&["--format", "text"], "unknown format text: expected json, mermaid, inventory"),
        (&["--assist-plan", "--format", "jsoon"], "unknown format jsoon: expected json, mermaid, inventory"),
    ] {
        let output = run(&[args, &["--out", "kept.txt"]].concat());
        assert!(!output.status.success(), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}: {}", String::from_utf8_lossy(&output.stdout));
        assert_eq!(String::from_utf8_lossy(&output.stderr).trim_end(), format!("owlr map: {message}"), "{args:?}");
        assert_eq!(fs::read_to_string(root.join("kept.txt")).unwrap(), "previous output", "{args:?}");
    }

    // Valid choices keep working: an inventory needs no assisted setup, and
    // each Mermaid view renders once the project is set up.
    let inventory = run(&["--format", "inventory", "--view", "all"]);
    assert!(inventory.status.success(), "{}", String::from_utf8_lossy(&inventory.stderr));
    assert!(serde_json::from_slice::<Value>(&inventory.stdout).is_ok());
    for view in ["all", "architecture", "data", "pages"] {
        assert!(!map(root, &["--format", "mermaid", "--view", view]).is_empty(), "{view}");
    }
}

#[test]
fn only_real_fetch_calls_link_to_known_routes() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    write(root, &[
        ("package.json", r#"{"dependencies":{"express":"^4"}}"#),
        (
            "server.js",
            r#"
const express = require('express');
const app = express();
app.get('/old', oldHandler);
app.get('/sample', sampleHandler);
app.get('/multi', multiHandler);
app.get('/live', liveHandler);
"#,
        ),
        (
            "client.ts",
            r#"
// fetch('/old')
const example = "fetch('/sample')"
/*
fetch('/multi')
*/
prefetch('/old');
await fetch('/live');
"#,
        ),
    ]);

    let model: Value = serde_json::from_slice(&map(root, &["."])).unwrap();
    let calls: Vec<_> = model["clientCalls"]
        .as_array()
        .unwrap()
        .iter()
        .map(|call| (call["line"].as_u64(), call["path"].as_str(), call["route"].as_str()))
        .collect();
    assert_eq!(calls, [(Some(8), Some("/live"), Some("GET /live"))]);
}
