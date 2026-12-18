use super::*;
use crate::map::build;

fn put(root: &Path, file: &str, body: &str) {
    let path = root.join(file);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, body).unwrap();
}

fn review(root: &Path, expected: &[&str]) -> Vec<u8> {
    let plan = Plan::prepare(root, false).unwrap();
    let choices = serde_json::to_value(&plan.choices.registrations).unwrap();
    let list = choices.as_array().unwrap();
    let names: BTreeSet<_> = list.iter().map(|v| v["name"].as_str().unwrap()).collect();
    assert_eq!(names, expected.iter().copied().collect(), "{choices}");
    assert!(list.iter().all(|v| v["uses"].as_u64().unwrap() > 0));
    assert!(plan.prompt.len() <= LIMIT);
    assert!(!plan.prompt.contains("private-value"));
    let answer = |ids: Value| {
        json!({"components":[],"httpClients":[],"registrations":ids})
            .to_string()
            .into_bytes()
    };
    for invalid in [
        json!([0, 0]),
        json!([list.len()]),
        json!([{"name":"injected"}]),
        json!(["0"]),
    ] {
        assert!(plan.validate(&answer(invalid)).is_err());
    }
    assist(root, Some(&plan.id), |prompt| {
        assert_eq!(prompt, plan.prompt);
        Ok(answer(json!((0..list.len()).collect::<Vec<_>>())))
    })
    .unwrap();
    let saved = original(root).unwrap().unwrap();
    let doc: Value = serde_json::from_slice(&saved).unwrap();
    assert!(
        doc["assisted"]["registrations"]
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v.as_object().unwrap().len() == 3)
    );
    assert!(!String::from_utf8_lossy(&saved).contains("private-value"));
    saved
}

#[test]
fn api_helpers_are_selected_once_then_rechecked_at_each_use() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "shop/pyproject.toml", "");
    put(
        root,
        "shop/bindings.py",
        r#"from fastapi import APIRouter
def expose(target, suffix, fn, verb):
    target.add_api_route('/v2' + suffix, fn, methods=[verb])
def socket(target, path):
    return target.websocket(path)
def build_router(base):
    return APIRouter(prefix=base)
def install(server, router, base):
    server.include_router(router, prefix=base)
def conditional(server, path, fn):
    if enabled:
        server.add_api_route(path, fn, methods=["POST"])
"#,
    );
    put(
        root,
        "shop/main.py",
        r#"from fastapi import FastAPI
from .bindings import expose as publish, socket, build_router, install
app = FastAPI()
def list_items(): pass
def save(): pass
items = [('/private-value', list_items, 'GET'), ('/save', save, 'POST')]
for url, fn, method in items:
    publish(app, url, fn, method)
publish(app, getenv('DYNAMIC'), save, 'DELETE')
@socket(app, '/stream')
async def watch(socket): pass
router = build_router('/catalog')
@router.get('/all')
def all_items(): pass
install(app, router, '/internal')
"#,
    );
    let saved = review(root, &["expose", "socket", "build_router", "install"]);
    let model = build(root).unwrap();
    let paths = model
        .routes
        .iter()
        .map(|r| r.key())
        .collect::<BTreeSet<_>>();
    assert_eq!(
        paths,
        [
            "GET /v2/private-value",
            "POST /v2/save",
            "WS /stream",
            "GET /internal/catalog/all"
        ]
        .map(str::to_owned)
        .into()
    );
    assert!(
        model
            .routes
            .iter()
            .find(|r| r.handler == "all_items")
            .unwrap()
            .mount_hint
    );
    assert!(
        model
            .routes
            .iter()
            .any(|r| r.protocol() == "ws" && r.handler == "watch")
    );
    assert!(
        !model.api_handlers["shop/main.py"]
            .iter()
            .any(|h| h.line == 8)
    );
    assert!(
        model
            .diagnostics
            .iter()
            .any(|w| w.contains("unresolved registrations: 1"))
    );
    let new_file = r#"from fastapi import FastAPI
from .bindings import expose
app = FastAPI()
def load(): pass
expose(app, suffix='/next', fn=load, verb='PATCH')
"#;
    put(root, "shop/extra.py", new_file);
    put(root, "shop/tests/test_fake.py", new_file);
    put(root, "other/pyproject.toml", "");
    put(
        root,
        "other/main.py",
        &new_file.replace(".bindings", "bindings"),
    );
    assert_eq!(
        build(root)
            .unwrap()
            .routes
            .iter()
            .filter(|r| r.path == "/v2/next")
            .count(),
        1
    );
    put(root, "shop/bindings.py", "def expose(*args): pass\n");
    let stale = build(root).unwrap();
    assert!(stale.routes.is_empty());
    assert!(
        stale
            .diagnostics
            .iter()
            .any(|w| w.contains("without a current matching use"))
    );
    assert_eq!(original(root).unwrap().unwrap(), saved);
}

#[test]
fn global_decorator_uses_the_defining_router_and_rejects_rebound_names() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "bindings.py",
        r#"from fastapi import APIRouter
router = APIRouter(prefix='/orders')
def endpoint(path): return router.get(path)
"#,
    );
    put(
        root,
        "main.py",
        r#"from fastapi import FastAPI
from bindings import router
app = FastAPI()
app.include_router(router, prefix='/v3')
"#,
    );
    put(
        root,
        "pages.py",
        r#"from bindings import endpoint as fetch
from fastapi import APIRouter
router = APIRouter(prefix='/unrelated')
@fetch('/recent')
def recent(): pass
"#,
    );
    put(
        root,
        "too_early.py",
        "@fetch('/before')\ndef one(): pass\nfrom bindings import endpoint as fetch\n",
    );
    put(
        root,
        "conflict.py",
        "from module import endpoint\nfrom bindings import endpoint\n@endpoint('/dup')\ndef one(): pass\n",
    );
    put(
        root,
        "shadow.py",
        "from bindings import endpoint\nendpoint = something()\n@endpoint('/shadow')\ndef one(): pass\n",
    );
    put(
        root,
        "shadow_db.py",
        "from redis import Redis\ndef db(Redis): return Redis()\ncache = db(other)\n",
    );
    assert!(build(root).unwrap().routes.is_empty());
    review(root, &["endpoint"]);
    let model = build(root).unwrap();
    assert_eq!(model.routes.len(), 1);
    let route = &model.routes[0];
    assert_eq!(route.key(), "GET /v3/orders/recent");
    assert_eq!(route.file, "pages.py");
    assert_eq!(route.source, "fastapi-registration");
}

#[test]
fn factory_command_and_workflow_calls_need_local_proof_and_reject_stale_targets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "bindings.py",
        r#"from cassandra.cluster import Cluster
def db():
    return Cluster("private-value")
def publish(file):
    return engine.deploy(resource=file)
def command(group, label):
    return group.add_parser(label)
"#,
    );
    put(
        root,
        "main.py",
        r#"from bindings import db, command
import argparse
cli = argparse.ArgumentParser()
subs = cli.add_subparsers()
command(subs, "review")
command(other, "unrelated")
cluster = db()
"#,
    );
    put(
        root,
        "jobs.py",
        r#"from bindings import publish
publish('flows/check.bpmn')
publish('flows/missing.dmn')
publish('../flows/check.bpmn')
"#,
    );
    put(root, "flows/check.bpmn", "<definitions/>");
    let saved = review(root, &["command", "db", "publish"]);
    put(
        root,
        "extra.py",
        "import bindings as helpers\ndef connection(): return helpers.db()\ndef shadowed(helpers): return helpers.db()\n",
    );
    let snapshot = || serde_json::to_value(build(root).unwrap()).unwrap();
    let m = snapshot();
    assert_eq!(m["commands"].as_array().unwrap().len(), 1);
    assert_eq!(m["commands"][0]["name"], "review");
    assert_eq!(m["commands"][0]["registration"], true);
    assert_eq!(
        m["stores"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|e| e["kind"] == "factory")
            .count(),
        2
    );
    assert_eq!(m["resources"]["extra.py"], json!(["Cassandra"]));
    let refs: Vec<_> = m["dependencies"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "workflow")
        .collect();
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0]["to"], "flows/check.bpmn");
    assert_eq!(refs[0]["candidate"], true);
    assert_eq!(m["responsibilities"]["jobs.py"]["kind"], "workflow");
    assert_eq!(m["responsibilities"]["jobs.py"]["source"], "assisted");
    assert!(!m.to_string().contains("private-value"));
    fs::remove_file(root.join("flows/check.bpmn")).unwrap();
    put(
        root,
        "bindings.py",
        "def db(): return object()\ndef command(group, label): pass\ndef publish(file): return engine.deploy(resource=file)\n",
    );
    let stale = snapshot();
    assert!(stale["commands"].is_null() && stale["stores"].is_null());
    assert!(!stale.to_string().contains("flows/check.bpmn"));
    assert_eq!(original(root).unwrap().unwrap(), saved);
}

#[test]
fn flutter_helpers_require_a_visible_definition_and_current_builder() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "ui/pubspec.yaml", "name: example\n");
    put(
        root,
        "ui/lib/helper.dart",
        r#"import 'package:go_router/go_router.dart';
GoRoute screen({required String uri, required WidgetBuilder view}) =>
    GoRoute(path: uri, builder: view);
"#,
    );
    put(root, "ui/lib/widget.dart", "class DetailView {}\n");
    let routes = r#"import 'helper.dart';
import 'widget.dart';
final pages = [
  GoRoute(path: '/not-imported', builder: (c, s) => const DetailView()),
  screen(uri: '/private-value', view: (c, s) => const DetailView()),
  screen(uri: dynamicPath(), view: (c, s) => const DetailView()),
  screen(uri: '/unknown', view: (c, s) => Missing()),
];
"#;
    put(root, "ui/lib/registry.dart", routes);
    let saved = review(root, &["screen"]);
    put(
        root,
        "ui/lib/more.dart",
        &routes.replace("private-value", "new"),
    );
    put(
        root,
        "ui/lib/unrelated.dart",
        &routes
            .replace("import 'helper.dart';", "")
            .replace("private-value", "wrong"),
    );
    let local = build(root).unwrap();
    assert_eq!(local.pages.len(), 2);
    assert!(
        local
            .pages
            .iter()
            .all(|p| p.registration && p.file == "ui/lib/widget.dart")
    );
    assert!(
        local
            .pages
            .iter()
            .any(|p| p.path == "/new" && p.declaration.as_deref() == Some("ui/lib/more.dart"))
    );
    put(
        root,
        "ui/lib/helper.dart",
        "Object screen({String uri, Object view}) => Object();",
    );
    let stale = build(root).unwrap();
    assert!(stale.pages.is_empty());
    assert!(stale.diagnostics.iter().any(|d| d.contains("Page helpers")));
    assert_eq!(original(root).unwrap().unwrap(), saved);
}

#[test]
fn finite_dictionary_and_method_list_replay_without_executing_a_registry() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "service/pyproject.toml", "");
    put(
        root,
        "service/helpers.py",
        r#"BASE = "/api"
def add(api, url, fn, verbs):
    api.add_api_route(BASE + url, fn, methods=verbs)
"#,
    );
    put(
        root,
        "service/main.py",
        r#"from fastapi import FastAPI
from . import helpers
app = FastAPI()
def list_entries(): pass
def info(): pass
paths = {"/list": list_entries, "/info": info}
for key, handler in paths.items():
    helpers.add(app, key, handler, ["GET", "HEAD"])
for key, handler in {"/dup": info, "/dup": list_entries}.items():
    helpers.add(app, key, handler, ["PUT"])
for key, handler in runtime().items():
    helpers.add(app, key, handler, ["POST"])
helpers.add(app, "/invalid", info, ["WS"])
"#,
    );
    review(root, &["add"]);
    let map = build(root).unwrap();
    assert_eq!(map.routes.len(), 4);
    assert!(
        map.routes
            .iter()
            .all(|r| matches!(r.path.as_str(), "/api/list" | "/api/info")
                && matches!(r.method.as_str(), "GET" | "HEAD")
                && r.protocol() == "http")
    );
    assert!(
        map.diagnostics
            .iter()
            .any(|s| s.contains("unresolved registrations: 3"))
    );
}

#[test]
fn registration_budget_preserves_manual_settings_and_allows_abstention() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        ".owlr/project.json",
        r#"{"version":1,"responsibilities":{"main.py":"entry"}}"#,
    );
    let mut source = "from fastapi import FastAPI\napp = FastAPI()\n".to_string();
    for i in 0..70 {
        source.push_str(&format!("def route_{i}(path): return app.get(path)\n@route_{i}('/private-value/{i}')\ndef view_{i}(): pass\n"));
    }
    source.push_str("@route_69('/second')\ndef second(): pass\n");
    put(root, "main.py", &source);
    let plan = Plan::prepare(root, false).unwrap();
    let choices = serde_json::to_value(&plan.choices.registrations).unwrap();
    // Every convention reaches the review. None is dropped to fit a budget.
    assert_eq!(choices.as_array().unwrap().len(), 70);
    assert_eq!(plan.pages(), 1);
    assert_eq!(choices[0]["name"], "route_69");
    assert!(plan.prompt.len() <= LIMIT && !plan.prompt.contains("private-value"));
    let select = |indexes: Value| {
        Ok(
            json!({"components":[],"httpClients":[],"registrations":indexes})
                .to_string()
                .into_bytes(),
        )
    };
    assist(root, Some(&plan.id), |_| select(json!([]))).unwrap();
    assert!(build(root).unwrap().routes.is_empty());
    assist(root, None, |_| select(json!([0]))).unwrap();
    assert_eq!(build(root).unwrap().routes.len(), 2);
    let saved: Value = serde_json::from_slice(&require(root).unwrap()).unwrap();
    assert_eq!(saved["responsibilities"]["main.py"], "entry");
    assert_eq!(
        saved["assisted"]["registrations"],
        json!([{"kind":"http","file":"main.py","name":"route_69"}])
    );
}

#[test]
fn literal_api_registries_need_no_convention_and_dynamic_inputs_stay_unresolved() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "main.py",
        r#"from fastapi import FastAPI
app = FastAPI()
def read(): pass
def listen(): pass
for path, cb in [('/one', read), ('/two', read)]:
    app.add_api_route(path, cb, methods=['GET', 'POST'])
app.add_api_websocket_route('/one', listen)
app.add_api_route(env(), read, methods=['DELETE'])
app.add_api_route('/wrong', read, methods=[method()])
"#,
    );
    assist(root, None, |_| {
        Ok(br#"{"components":[],"httpClients":[]}"#.to_vec())
    })
    .unwrap();
    let model = build(root).unwrap();
    assert_eq!(model.routes.len(), 5);
    assert!(
        model
            .routes
            .iter()
            .all(|r| matches!(r.path.as_str(), "/one" | "/two"))
    );
    assert_eq!(
        model.routes.iter().filter(|r| r.protocol() == "ws").count(),
        1
    );
    assert!(
        model
            .diagnostics
            .iter()
            .any(|w| w.contains("unresolved registrations: 2"))
    );
}
