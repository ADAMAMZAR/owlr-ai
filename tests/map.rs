use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn map(dir: &Path, args: &[&str]) -> Vec<u8> {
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
