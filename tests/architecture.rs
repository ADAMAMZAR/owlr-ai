use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

fn put(root: &Path, path: &str, body: &str) {
    let content = if path == ".owlr/project.json" {
        let mut document: Value = serde_json::from_str(body).unwrap();
        document["assisted"] = json!({"version":1, "components":[], "httpClients":[]});
        document.to_string()
    } else {
        body.into()
    };
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn snapshot(root: &Path) -> Value {
    if !root.join(".owlr/project.json").exists() {
        put(root, ".owlr/project.json", r#"{"version":1}"#);
    }
    let result = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .arg("map")
        .arg(root)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    serde_json::from_slice(&result.stdout).unwrap()
}

#[test]
fn local_areas_use_paths_and_verified_signals_without_changing_dependencies() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "shop/pubspec.yaml",
        "name: shop\ndependencies:\n  flutter:\n    sdk: flutter\n",
    );
    for (path, body) in [
        (
            "shop/lib/screens/all.dart",
            "import '../widgets/card.dart';",
        ),
        ("shop/lib/widgets/card.dart", "class Card {}"),
        (
            "shop/lib/feed/summary.dart",
            "class Summary extends StatelessWidget {}",
        ),
        (
            "shop/lib/feed/cart.dart",
            "class Cart extends ChangeNotifier {}",
        ),
        (
            "shop/lib/feed/CartPage.dart",
            "class CartPage extends StatelessWidget {}",
        ),
        ("shop/lib/router.dart", "class Router {}"),
        ("shop/lib/providers/cart.dart", "class Cart {}"),
        ("shop/lib/models/item.dart", "class Item {}"),
        ("shop/android/build.gradle", "// Android"),
        ("shop/test/home_test.dart", "void main() {}"),
        ("api/jobs/sync.py", "def sync(): pass"),
        ("api/services/work.py", "def run(): pass"),
        ("api/auth/check.py", "def check(): pass"),
        (
            "api/dispatch/query.py",
            "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/items')\ndef items(): pass",
        ),
        ("api/dispatch/other.py", "class Other: pass"),
        (
            "api/dispatch/nested/pyproject.toml",
            "[project]\nname = 'nested'\n",
        ),
        ("api/dispatch/nested/opaque.py", "class Nested: pass"),
        ("docs/guide.md", "# Notes"),
    ] {
        put(root, path, body);
    }
    let before = snapshot(root);
    fs::write(
        root.join(".owlr/project.json"),
        json!({"version":1,"assisted":{"version":1,"components":[],"httpClients":[],
        "responsibilities":{"api/dispatch":"jobs"}}})
        .to_string(),
    )
    .unwrap();
    let after = snapshot(root);
    for (path, area) in [
        ("shop/lib/screens/all.dart", "pages"),
        ("shop/lib/widgets/card.dart", "ui"),
        ("shop/lib/feed/summary.dart", "ui"),
        ("shop/lib/feed/cart.dart", "state"),
        ("shop/lib/feed/CartPage.dart", "pages"),
        ("shop/lib/router.dart", "pages"),
        ("shop/lib/providers/cart.dart", "state"),
        ("shop/lib/models/item.dart", "models"),
        ("shop/android/build.gradle", "platform"),
        ("shop/test/home_test.dart", "tests"),
        ("api/jobs/sync.py", "jobs"),
        ("api/services/work.py", "logic"),
        ("api/auth/check.py", "security"),
        ("api/dispatch/query.py", "api"),
        ("api/dispatch/other.py", "jobs"),
        ("api/dispatch/nested/opaque.py", "other"),
    ] {
        assert_eq!(after["responsibilities"][path]["kind"], area, "{path}");
    }
    assert_eq!(
        after["responsibilities"]["api/dispatch/query.py"]["source"],
        "scanner"
    );
    assert_eq!(before["dependencies"], after["dependencies"]);
    assert_eq!(before["modules"], after["modules"]);
    assert_eq!(
        after["files"].as_object().unwrap().len(),
        after["responsibilities"].as_object().unwrap().len()
    );
    assert!(after["files"]["docs/guide.md"].is_null());
    assert!(
        after["support"]
            .as_object()
            .unwrap()
            .values()
            .any(|paths| paths.as_array().unwrap().contains(&json!("docs/guide.md")))
    );
}

#[test]
fn multiline_imports_retain_their_source_location_and_only_link_local_modules() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "shop/api.py",
        "# handlers\nfrom . import (\n    repository as repo,\n    missing,\n    models,  # local only\n)\n",
    );
    put(root, "shop/repository.py", "def find(): pass");
    put(root, "shop/models.py", "class Record: pass");
    let map = snapshot(root);
    let deps = map["dependencies"].as_array().unwrap();
    assert_eq!(deps.len(), 2);
    assert!(
        deps.iter()
            .all(|e| e["from"] == "shop/api.py" && e["kind"] == "import" && e["line"] == 2)
    );
    assert_eq!(deps[0]["to"], "shop/models.py");
    assert_eq!(deps[1]["to"], "shop/repository.py");
}

#[test]
fn first_scan_is_explicit_and_plan_is_read_only() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "ui/main.dart", "api.get('/omitted');");
    put(root, "README.md", "The mobile client uses a web service.\n");
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_owlr"))
            .current_dir(root)
            .arg("map")
            .args(args)
            .output()
            .unwrap()
    };
    let initial: Value = serde_json::from_slice(&run(&["--scan-status"]).stdout).unwrap();
    assert_eq!(initial["initialized"], false);
    let plan: Value = serde_json::from_slice(&run(&["--assist-plan"]).stdout).unwrap();
    assert_eq!(plan["version"], 2);
    assert_eq!(plan["maxRounds"], 3);
    assert!(plan["guide"].as_str().unwrap().contains("proposals"));
    assert!(plan["notice"].as_str().unwrap().contains("tokens"));
    assert!(plan["context"].to_string().contains("The mobile client"));
    assert!(!plan["prompt"].as_str().unwrap().contains("The mobile client"));
    let denied = run(&["--assist", "--agent", "codex", "--model", "test"]);
    assert!(!denied.status.success());
    assert!(String::from_utf8_lossy(&denied.stderr).contains("--plan-id"));
    let stale = run(&["--assist", "--agent", "codex", "--model", "test", "--plan-id", &"f".repeat(64)]);
    assert!(!stale.status.success());
    assert!(String::from_utf8_lossy(&stale.stderr).contains("changed"));
    assert_eq!(plan["clients"], 1);
    assert!(!plan["prompt"].as_str().unwrap().contains("/omitted"));
    assert!(!root.join(".owlr").exists());
    fs::create_dir(root.join(".owlr")).unwrap();
    fs::write(root.join(".owlr/project.json"), r#"{"version":1}"#).unwrap();
    assert!(run(&["--check-config"]).status.success());
    assert!(run(&["--format", "inventory"]).status.success());
    for args in [
        &[][..],
        &["--format", "mermaid"],
        &["--out", "snapshot.json"],
    ] {
        let output = run(args);
        assert!(!output.status.success());
        assert!(String::from_utf8_lossy(&output.stderr).contains("AI-Assisted"));
    }
    assert!(!root.join("snapshot.json").exists());
    use std::{io::Write, process::Stdio};
    let mut session = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .current_dir(root)
        .args(["map", ".", "--session", "--out", "snapshot.json"])
        .stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    session.stdin.take().unwrap().write_all(b"null\n").unwrap();
    let result = session.wait_with_output().unwrap();
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("AI-Assisted"));
    assert!(!root.join("snapshot.json").exists());
    for args in [
        &["--assist"][..],
        &["--assist", "--agent", "codex"],
        &["--assist", "--model", "test"],
        &["--assist", "--agent", "invalid", "--model", "test"],
    ] {
        assert!(!run(args).status.success());
    }
    assert_eq!(
        fs::read_to_string(root.join(".owlr/project.json")).unwrap(),
        r#"{"version":1}"#
    );
}

#[test]
fn watched_updates_match_fresh_scans_and_rediscover_changed_inputs() {
    use std::{
        io::{BufRead, BufReader, Write},
        process::Stdio,
    };
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    let output = dir.path().join("result.json");
    put(&root, "src/a.py", "import b\n");
    put(&root, "src/b.py", "pass\n");
    put(&root, ".owlr/project.json", r#"{"version":1}"#);
    let mut child = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .arg("map")
        .arg(&root)
        .args(["--session", "--out"])
        .arg(&output)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut results = BufReader::new(child.stdout.take().unwrap());
    let mut request = |line: &str, expected: &str| {
        writeln!(input, "{line}").unwrap();
        let mut reply = String::new();
        results.read_line(&mut reply).unwrap();
        assert_eq!(reply.trim(), expected);
        let cold = Command::new(env!("CARGO_BIN_EXE_owlr"))
            .arg("map")
            .arg(&root)
            .output()
            .unwrap();
        assert!(cold.status.success());
        assert_eq!(fs::read(&output).unwrap(), cold.stdout);
    };
    request("null", "scanned");
    put(
        &root,
        "src/a.py",
        "from beanie import Document\nclass Note(Document):\n    body: str\nclient(url='/notes', method='GET')\n",
    );
    request(r#"["src/a.py"]"#, "updated");
    put(&root, "src/a.py", "class New: pass");
    request(r#"["src/a.py"]"#, "updated");
    put(&root, "src/c.py", "import a");
    request(r#"["src/c.py"]"#, "scanned");
    fs::remove_file(root.join("src/a.py")).unwrap();
    request(r#"["src/a.py"]"#, "scanned");
    put(
        &root,
        ".owlr/project.json",
        r#"{"version":1,"exclude":["src/c.py"]}"#,
    );
    request(r#"["src/b.py"]"#, "scanned");
    request(r#"[".owlr/project.json"]"#, "scanned");
    request(r#"["../outside"]"#, "scanned");
    drop(input);
    assert!(child.wait().unwrap().success());
}

#[test]
fn exports_are_lookups_for_the_assisted_scan_and_never_links() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "a/x.ts", "import '../b/y';");
    put(root, "b/y.ts", "");
    put(
        root,
        "graphify-out/graph.json",
        r#"{"directed":false,"nodes":[
        {"id":"a","source_file":"a/x.ts"},{"id":"b","source_file":"b/y.ts"},{"id":"c","source_file":"../other"}],
        "links":[{"source":"b","target":"a","_src":"a","_tgt":"b","relation":"imports","confidence":"EXTRACTED"},
                 {"source":"a","target":"b","_src":"a","_tgt":"b","relation":"calls","confidence":"INFERRED"}]}"#,
    );
    put(
        root,
        ".owlr/codebase-memory.json",
        r#"{"columns":["dst","kind","src"],
        "rows":[["a/x.ts","CALLS","b/y.ts"],["absent.ts","IMPORTS","a/x.ts"]]}"#,
    );
    assert_eq!(snapshot(root)["dependencies"].as_array().unwrap().len(), 1);
    put(
        root,
        ".owlr/project.json",
        r#"{"version":1,"providers":{"graphify":true,"codebaseMemory":true}}"#,
    );
    let m = snapshot(root);
    let edges = m["dependencies"].as_array().unwrap();
    assert_eq!(edges.len(), 1);
    assert_eq!(edges[0]["sources"], json!(["js-ts"]));
    // The assisted scan may look them up, with file paths and relations only.
    let plan = Command::new(env!("CARGO_BIN_EXE_owlr")).arg("map").arg(root).arg("--assist-plan").output().unwrap();
    assert!(plan.status.success(), "{}", String::from_utf8_lossy(&plan.stderr));
    let plan: Value = serde_json::from_slice(&plan.stdout).unwrap();
    let links: Vec<_> = plan["context"].as_array().unwrap().iter().filter(|t| t["tool"] == "graphLinks").collect();
    assert_eq!(links.len(), 2, "{links:?}");
    assert_eq!(links[0]["file"], "a/x.ts");
    assert_eq!(links[0]["evidence"]["links"], json!([{"to":"b/y.ts","via":["graphify import"]}]));
    assert_eq!(links[1]["file"], "b/y.ts");
    assert_eq!(links[1]["evidence"]["links"][0]["to"], "a/x.ts");
    assert!(links[1]["evidence"]["links"][0]["via"].as_array().unwrap().contains(&json!("codebase-memory call")));
    assert!(!plan.to_string().contains("../other") && !plan.to_string().contains("absent.ts"));
    put(root, "graphify-out/graph.json", "bad data");
    assert_eq!(snapshot(root)["dependencies"][0]["sources"], json!(["js-ts"]));
}

#[test]
fn named_requests_match_only_unique_mounted_endpoints() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "store/pubspec.yaml",
        "name: store\ndependencies:\n  flutter:\n    sdk: flutter",
    );
    put(
        root,
        "store/lib/client.dart",
        r#"
final result = client.request(
  apiUrl: '${base}/v2/orders/$id?key=private',
  callType: RequestType.GET, headers: buildHeaders(),
);
// client.request(apiUrl: '/fake', method: 'PUT');
client.request(apiUrl: '/prefix/' + value, method: 'PUT');
client.request(apiUrl: '/v2/orders/33', method: operation);
client.request(apiUrl: '/v2/orders/33', method: 'DELETE');
"#,
    );
    put(
        root,
        "website/package.json",
        r#"{"dependencies":{"react":"*"}}"#,
    );
    put(
        root,
        "website/page.ts",
        "client({url: '/v2/orders/42', method: 'get'});",
    );
    put(root, "service/pyproject.toml", "");
    put(
        root,
        "service/start.py",
        r#"from fastapi import FastAPI
from .group import router as orders
app = FastAPI()
app.include_router(
    orders, prefix='/v2',
)
"#,
    );
    put(
        root,
        "service/group.py",
        "from fastapi import APIRouter\nfrom . import api\nrouter = APIRouter()\nrouter.include_router(api.router)\n",
    );
    put(
        root,
        "service/api.py",
        "from fastapi import APIRouter\nrouter = APIRouter(\n    prefix='/orders',\n)\n@router.get(\n    '/{id}',\n)\ndef read(id): pass\n",
    );
    let m = snapshot(root);
    assert_eq!(m["technologies"]["store"], json!(["Flutter"]));
    assert_eq!(m["technologies"]["website"], json!(["React"]));
    assert_eq!(m["technologies"]["service"], json!(["FastAPI"]));
    let calls = m["possibleCalls"].as_array().unwrap();
    assert_eq!(calls.len(), 3);
    assert_eq!(
        calls
            .iter()
            .filter(|c| c["route"] == "GET /v2/orders/:id")
            .count(),
        2
    );
    assert!(
        calls
            .iter()
            .any(|c| c["path"] == "/v2/orders/*" && c["line"] == 2)
    );
    assert!(!m.to_string().contains("private"));
    let links: Vec<_> = m["dependencies"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|d| d["kind"] == "http")
        .collect();
    assert_eq!(links.len(), 2);
    assert!(links.iter().all(|d| d["candidate"] == true
        && d["to"] == "service/api.py"
        && d["sources"] == json!(["http-wrapper"])));
    put(
        root,
        "service/second.py",
        "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/v2/orders/{other}')\ndef fetch(): pass\n",
    );
    let m = snapshot(root);
    assert!(
        m["possibleCalls"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["route"].is_null())
    );
}

#[test]
fn inherited_document_fields_keep_the_declaring_module_and_static_type() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "core/base.py",
        r#"from beanie import Document
from pydantic import BaseModel, Field
from typing import Annotated
class Meta(BaseModel):
    value: str
class Record(Document):
    metadata: Meta
    labels: Annotated[dict[str, int], Field()]
"#,
    );
    put(
        root,
        "core/records.py",
        "from .base import Record\nclass Note(Record):\n    title: str\n",
    );
    let m = snapshot(root);
    let fields = &m["documentModels"]["core/records.py#Note"]["fields"];
    assert_eq!(fields[0]["file"], "core/base.py");
    assert_eq!(fields[0]["target"], "core/base.py#Meta");
    assert_eq!(fields[1]["type"], "dict[str, int]");
    assert_eq!(fields[2]["name"], "title");
}

#[test]
fn document_schemas_are_reachable_static_and_diffable() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    let models = r#"from beanie import Document, Indexed, Link
from pydantic import BaseModel, Field
from pymongo import IndexModel
class NotStored(BaseModel):
    transient: int
class Address(BaseModel):
    city: str
class Customer(Document):
    email: Indexed(str, unique=True)
class Order(Document):
    address: Address | None = None
    buyer: Link[Customer]
    quantity: int = Field(ge=1, alias='qty')
    notes: str = 'private'
    class Settings:
        name = 'orders'
        indexes = ['buyer', IndexModel([('qty', -1), ('buyer', 1)], unique=True)]
"#;
    put(&root, "app/models.py", models);
    put(
        &root,
        "app/store.py",
        "from .models import Order as Item\nx = Item.find_one({})\nItem.insert_many([])\n",
    );
    put(
        &root,
        "other/store.py",
        "class Document: pass\nclass Order(Document): pass\nOrder.delete_all()\n",
    );
    let m = snapshot(&root);
    let docs = &m["documentModels"];
    assert_eq!(docs.as_object().unwrap().len(), 3);
    let orders = &docs["app/models.py#Order"];
    assert_eq!(orders["collection"], "orders");
    assert_eq!(orders["fields"][0]["target"], "app/models.py#Address");
    assert_eq!(orders["fields"][0]["relation"], "embedded");
    assert_eq!(orders["fields"][1]["relation"], "link");
    assert_eq!(orders["fields"][2]["constraints"], json!(["ge=1"]));
    assert_eq!(orders["fields"][2]["alias"], "qty");
    assert_eq!(
        orders["indexes"],
        json!(["buyer", "qty desc, buyer asc · unique"])
    );
    assert_eq!(
        docs["app/models.py#Customer"]["indexes"],
        json!(["email · unique"])
    );
    assert_eq!(orders["accesses"].as_array().unwrap().len(), 2);
    assert_eq!(orders["accesses"][0]["operation"], "read · find_one");
    assert_eq!(orders["accesses"][1]["operation"], "write · insert_many");
    assert!(!m.to_string().contains("private"));
    put(dir.path(), "a.json", &m.to_string());
    put(
        &root,
        "app/models.py",
        &format!("\n{}", models.replace("quantity: int", "quantity: float")),
    );
    put(dir.path(), "b.json", &snapshot(&root).to_string());
    let diff = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .current_dir(dir.path())
        .args(["map", "diff", "a.json", "b.json"])
        .output()
        .unwrap();
    let diff = String::from_utf8_lossy(&diff.stdout);
    assert!(
        diff.contains("~1 document changed") && diff.contains("~ document app/models.py#Order"),
        "{diff}"
    );
}

#[test]
fn cleanup_needs_coverage_and_preserves_external_entries_and_isolated_cycles() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "app/package.json", "{}");
    put(root, "app/main.ts", "import './used';");
    put(root, "app/used.ts", "export const used = true;");
    put(root, "app/a.ts", "import './b';");
    put(root, "app/b.ts", "import './a';");
    put(root, "app/orphan.ts", "const value = 2;");
    put(root, "app/plugins/hooks.ts", "export function register() {}");
    put(root, "app/tests/spec.ts", "const fake = 1;");
    put(root, "api/pyproject.toml", "");
    put(root, "api/app.py", "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/items')\ndef items(): pass");
    put(root, "library/package.json", "{}");
    put(root, "library/public.ts", "export function hello() {}");
    let unknown = snapshot(root);
    assert!(unknown["cleanup"]["candidates"].as_object().unwrap().is_empty());
    put(root, ".owlr/project.json", r#"{"version":1,"components":[
        {"path":"app","kind":"application","name":"App","entryPoints":["app/main.ts"]},
        {"path":"library","kind":"library","name":"Library","entryPoints":["library/public.ts"]}
    ]}"#);
    let m = snapshot(root);
    assert_eq!(m["cleanup"]["candidates"], json!({
        "app/orphan.ts":"unreferenced", "app/a.ts":"unreachable", "app/b.ts":"unreachable"
    }));
    put(root, "app/main.ts", "import './used';\nimport(pluginName);");
    let guarded = snapshot(root);
    assert!(guarded["cleanup"]["candidates"].as_object().unwrap().is_empty());
    assert!(guarded["cleanup"]["excluded"]["Dynamic loading or reflection"].as_u64().unwrap() >= 3);
}

#[test]
fn api_evidence_is_scoped_to_declarations_and_excludes_literals_and_inactive_settings() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "shop/pyproject.toml", "");
    put(root, "shop/domain.py", "class Draft:\n    pass\nclass Result:\n    pass\ndef save(draft):\n    return Result()\n");
    put(root, "shop/main.py", r#"from fastapi import FastAPI, Security as Guard, Depends
from fastapi.middleware.gzip import GZipMiddleware as GZip
from starlette.middleware.cors import CORSMiddleware
from domain import Draft, Result, save
app = FastAPI(openapi_url="/private-value")
app.add_middleware(GZip)
app.add_middleware(CORSMiddleware, allow_origins=["private-value"])
@app.post("/items/{id}", response_model=Result)
async def new_item(id: int, draft: Draft, actor=Guard(current_user), db=Depends(pool), key="private-value"):
    return save(draft)
@app.get("/status")
def status():
    return "private-value"
from fastapi.security import APIKeyHeader as Header
token = Header(name="private-value")
"#);
    put(root, "proxy/nginx.conf", "listen 443 ssl http2;\nbrotli on;\n# gzip on;\nlimit_req zone=private-value;\n");
    put(root, "app.ts", "const app = await NestFactory.create(Main);\napp.enableCors();\napp.use(compression());\n@Controller('items')\nclass Items {\n@Post()\n@UseGuards(AdminGuard)\ncreate(@Body() dto: CreateItem): Promise<Item> {\n}\n@UseGuards(Reader)\n@Get()\nread() {\n if (ok) { return '}'; }\n}\n}");
    let m = snapshot(root);
    let settings = m["apiSettings"].as_array().unwrap();
    assert!(settings.iter().any(|e| e["package"] == "shop" && e["line"] == 6 && e["value"] == "Gzip middleware"));
    assert!(settings.iter().any(|e| e["value"] == "HTTP/2 · Nginx"));
    assert!(settings.iter().any(|e| e["kind"] == "openapi" && e["line"] == 5));
    assert!(settings.iter().any(|e| e["kind"] == "auth" && e["value"] == "API key in header"));
    assert!(settings.iter().any(|e| e["value"] == "Brotli · Nginx"));
    assert!(!settings.iter().any(|e| e["value"] == "Gzip · Nginx"));
    let handler = &m["apiHandlers"]["shop/main.py"][0];
    assert_eq!(handler["parameters"][1], "draft: Draft");
    assert_eq!(handler["response"], "Result");
    assert_eq!(handler["security"], json!(["current_user"]));
    assert_eq!(handler["dependencies"], json!(["pool"]));
    assert_eq!(handler["end"], 10);
    assert!(handler["references"].as_array().unwrap().iter().any(|e| e["file"] == "shop/domain.py" && e["name"] == "save"));
    assert!(m["apiHandlers"]["shop/main.py"][1]["security"].is_null());
    assert_eq!(m["apiHandlers"]["app.ts"][0]["security"][0], "AdminGuard");
    assert_eq!(m["apiHandlers"]["app.ts"][0]["parameters"][0], "dto: CreateItem");
    assert_eq!(m["apiHandlers"]["app.ts"][1]["security"][0], "Reader");
    assert_eq!(m["apiHandlers"]["app.ts"][1]["end"], 14);
    assert!(!m["apiSettings"].to_string().contains("private-value"));
    assert!(!m["apiHandlers"].to_string().contains("private-value"));
    assert_eq!(snapshot(root), m);
}

#[test]
fn profiles_and_store_evidence_are_local_and_independent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "tool/pyproject.toml", "[project]\nname='tool'\n");
    put(root, "tool/main.py", "import argparse\nparser = argparse.ArgumentParser()\nsub = parser.add_subparsers()\nsub.add_parser('list')\n");
    put(root, "svc/pyproject.toml", "[project]\ndependencies = ['cassandra-driver>=3']\n");
    put(root, "svc/driver.py", "from cassandra.cluster import Cluster as Store\ndef connect():\n    return Store(['hidden'])");
    put(root, "svc/second.py", "import cassandra.cluster as driver\nx = driver.Cluster()");
    put(root, "svc/third.py", "import cassandra.cluster\nx = cassandra.cluster.Cluster()");
    put(root, "svc/no.py", "from other import Cluster\nx = Cluster()\n# cassandra.cluster.Cluster()");
    put(root, "svc/init.cql", "-- CREATE TABLE ignored(a int);\nCREATE TABLE IF NOT EXISTS example.orders (\n id uuid PRIMARY KEY\n);");
    put(root, "aux/requirements.txt", "cassandra-driver==3.0\n");
    let m = snapshot(root);
    assert_eq!(m["profiles"]["tool"], "cli");
    assert_eq!(m["commands"][0]["name"], "list");
    for file in ["svc/driver.py", "svc/second.py", "svc/third.py"] {
        assert_eq!(m["resources"][file], json!(["Cassandra"]));
    }
    assert!(m["resources"]["svc/no.py"].is_null());
    assert!(m["resources"]["aux/requirements.txt"].is_null());
    let evidence = m["stores"].as_array().unwrap();
    assert_eq!(evidence.iter().filter(|e| e["kind"] == "dependency").count(), 2);
    assert_eq!(evidence.iter().filter(|e| e["kind"] == "schema").count(), 1);
    assert!(evidence.iter().any(|e| e["name"] == "example.orders"));
    assert!(!m.to_string().contains("hidden"));
    assert_eq!(m, snapshot(root));
}

#[test]
fn nested_flutter_routes_resolve_widgets_and_skip_dynamic_paths() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "ui/pubspec.yaml", "name: example\n");
    put(root, "ui/lib/screens.dart", r#"
import 'package:flutter/material.dart';
class CatalogWidget extends StatelessWidget {
  static const String routePath = '/catalog';
  static const routeName = 'catalog';
  void open() { context.pushNamed('view'); }
}"#);
    put(root, "ui/lib/router.dart", r#"
import 'package:go_router/go_router.dart';
import 'index.dart';
final routes = [FFRoute(name: CatalogWidget.routeName, path: CatalogWidget.routePath,
 builder: (context, params) => const CatalogWidget(), routes: [
  GoRoute(path: 'item', name: 'view', builder: build),
  GoRoute(path: '/bad' + suffix, builder: build),
  GoRoute(path: Hidden.routePath, builder: build),
  GoRoute(path: '/$id', builder: build),
 ])];"#);
    put(root, "ui/lib/index.dart", "export 'screens.dart';");
    put(root, "ui/lib/unrelated.dart", "class Hidden { static const routePath = '/no'; }");
    let m = snapshot(root);
    assert_eq!(m["pages"].as_array().unwrap().len(), 2);
    assert!(m["pages"].as_array().unwrap().iter().any(|p| p["file"] == "ui/lib/screens.dart"
        && p["declaration"] == "ui/lib/router.dart" && p["path"] == "/catalog"));
    assert_eq!(m["navigation"][0]["to"], "/catalog/item");
}

#[test]
fn dart_python_and_literal_routes_resolve_with_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "ui/pubspec.yaml", "name: example\n");
    put(
        root,
        "ui/lib/main.dart",
        r#"
import 'package:flutter/material.dart';
import 'package:example/screens/list.dart';
import 'package:http/http.dart' as http;
// import 'hidden.dart';
void main() {
  routes: {
    '/': (context) => Home(),
  },
  context.go('/items');
  await http.get(Uri.parse('/items'));
}"#,
    );
    put(
        root,
        "ui/lib/screens/list.dart",
        "import 'package:go_router/go_router.dart';\nGoRoute(path: '/items', builder: build),",
    );
    put(root, "ui/lib/hidden.dart", "");
    put(root, "api/pyproject.toml", "");
    put(
        root,
        "api/service/data.py",
        "import redis\nclient = redis.Redis()\nclass Store: pass",
    );
    put(
        root,
        "api/service/routes.py",
        r#"
from fastapi import FastAPI
from .data import Store
app = FastAPI()
@app.get("/items")
async def items():
    pass
@unrelated.post("/hidden")
def nope(): pass
"#,
    );
    let m = snapshot(root);
    assert_eq!(m["routes"].as_array().unwrap().len(), 1);
    assert_eq!(m["routes"][0]["handler"], "items");
    assert_eq!(m["routes"][0]["line"], 5);
    assert_eq!(m["clientCalls"][0]["route"], "GET /items");
    assert_eq!(m["pages"].as_array().unwrap().len(), 2);
    assert_eq!(m["navigation"][0]["to"], "/items");
    assert_eq!(m["resources"]["api/service/data.py"], json!(["Redis"]));
    let facts = m["dependencies"].as_array().unwrap();
    assert!(
        facts
            .iter()
            .any(|e| e["to"] == "ui/lib/screens/list.dart" && e["kind"] == "import")
    );
    assert!(
        facts
            .iter()
            .any(|e| e["to"] == "api/service/data.py" && e["line"] == 3)
    );
    assert!(
        facts
            .iter()
            .any(|e| e["kind"] == "http" && e["to"] == "api/service/routes.py")
    );
    assert!(!facts.iter().any(|e| e["to"] == "ui/lib/hidden.dart"));
    assert_eq!(m, snapshot(root));
}

#[test]
fn api_protocols_keep_socket_paths_rpc_contracts_and_http_matching_separate() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "shop/pyproject.toml", "");
    put(
        root,
        "shop/app.py",
        r#"from fastapi import FastAPI, APIRouter
from fastapi.security import HTTPBasic
from fastapi import Depends
app = FastAPI()
router = APIRouter(prefix="/chat")
@router.get("/{room}")
def history(room): pass
@router.websocket(path="/{room}", dependencies=[Depends(HTTPBasic())])
async def chat(room): pass
app.include_router(router, prefix="/v1")
async def stream(socket): pass
app.add_api_websocket_route("/feed", stream)
@app.websocket(variable)
async def dynamic(): pass
@unknown.websocket("/unrelated")
def other(): pass
"#,
    );
    put(
        root,
        "web/client.ts",
        "fetch('/v1/chat/general');\nfetch('/feed');\nfetch('/feed', { method: 'WS' });",
    );
    put(
        root,
        "rpc/controller.ts",
        r#"import { GrpcMethod, GrpcStreamMethod } from '@nestjs/microservices';
@Controller('ignored')
export class Items {
    @GrpcMethod('Catalog', 'Read')
    read() {}
    @GrpcStreamMethod('Catalog', 'Updates')
    stream() {}
    @GrpcMethod(service, 'Dynamic')
    skip() {}
    /*
    @GrpcMethod('Catalog', 'Ignored')
    ignore() {}
    */
}"#,
    );
    let m = snapshot(root);
    let routes = m["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 5, "{routes:?}");
    let route = |name| routes.iter().find(|r| r["handler"] == name).unwrap();
    assert_eq!(route("history")["path"], "/v1/chat/:room");
    assert!(route("history").get("protocol").is_none());
    assert_eq!(route("chat")["protocol"], "ws");
    assert_eq!(route("chat")["path"], "/v1/chat/:room");
    assert_eq!(route("chat")["access"]["declared"], json!(["HTTP Basic"]));
    assert_eq!(route("stream")["protocol"], "ws");
    assert_eq!(route("Items.read")["protocol"], "grpc");
    assert_eq!(route("Items.read")["path"], "Catalog/Read");
    assert_eq!(route("Items.stream")["path"], "Catalog/Updates");
    let calls = m["clientCalls"].as_array().unwrap();
    assert!(calls.iter().any(|c| c["route"] == "GET /v1/chat/:room"));
    assert_eq!(
        calls
            .iter()
            .filter(|c| c["path"] == "/feed" && c["route"].is_null())
            .count(),
        2
    );
}

#[test]
fn static_router_chain_recovers_prefixes_and_keeps_guards_scoped_to_each_mount() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "shop/pyproject.toml", "");
    put(
        root,
        "shop/urls.py",
        "ROOT = '/api'\nVERSION = ROOT + '/v2'\n",
    );
    put(
        root,
        "shop/policy.py",
        r#"from fastapi import Depends
from fastapi.security import HTTPBasic as Basic
basic = Basic()
def signed_in(credentials=Depends(basic)): pass
def db(): pass
"#,
    );
    put(
        root,
        "shop/views/__init__.py",
        "from .items import router as catalog\n",
    );
    put(
        root,
        "shop/views/items.py",
        r#"from fastapi import APIRouter, Depends
from policy import signed_in, db
AREA = "/items"
router = APIRouter(prefix=AREA)
@router.get("/")
def listing(session=Depends(db)): pass
@router.post("/")
def create(user=Depends(signed_in)): pass
"#,
    );
    put(
        root,
        "shop/main.py",
        r#"from fastapi import FastAPI, Depends
from policy import signed_in
from views import catalog as entries
from urls import VERSION
app = FastAPI()
def attach(parent, child, location):
    parent.include_router(child, prefix=location)
attach(app, entries, f"{VERSION}/public")
groups = [(entries, "/team", signed_in)]
for router, section, check in groups:
    app.include_router(router, prefix=section, dependencies=[Depends(check)])
"#,
    );
    let m = snapshot(root);
    let routes = m["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 4, "{routes:?}");
    for r in routes {
        assert_eq!(r["source"], "fastapi");
        let public = r["path"] == "/api/v2/public/items/";
        assert!(public || r["path"] == "/team/items/");
        if public && r["method"] == "GET" {
            assert!(r["access"].is_null());
        } else {
            assert_eq!(r["access"]["declared"], json!(["HTTP Basic"]));
        }
    }
}

#[test]
fn explicit_app_factory_and_literal_route_methods_keep_their_own_access_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "shop/pyproject.toml", "");
    put(
        root,
        "shop/views.py",
        r#"from fastapi import APIRouter, Depends
from fastapi.security import HTTPBearer
router = APIRouter()
@router.api_route("/items", methods=["GET", "OPTIONS"], dependencies=[Depends(HTTPBearer())])
def items(): pass
"#,
    );
    put(
        root,
        "shop/main.py",
        r#"from fastapi import FastAPI
import views
VERSION = "v3"
def create_app():
    instance = FastAPI()
    instance.include_router(views.router, prefix=f"/{VERSION}")
    return instance
app = create_app()
@app.trace("/diagnostics")
def diagnostics(): pass
"#,
    );
    let m = snapshot(root);
    let routes = m["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 3, "{routes:?}");
    for method in ["GET", "OPTIONS"] {
        let r = routes.iter().find(|r| r["method"] == method).unwrap();
        assert_eq!(r["path"], "/v3/items");
        assert_eq!(r["access"]["declared"], json!(["HTTP Bearer"]));
        assert_eq!(r["source"], "fastapi");
    }
    assert!(
        routes
            .iter()
            .any(|r| r["method"] == "TRACE" && r["access"].is_null())
    );
}

#[test]
fn unresolved_prefixes_cycles_and_uninvoked_setup_never_create_public_paths() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "main.py",
        r#"from fastapi import FastAPI, APIRouter
app = FastAPI()
route = APIRouter()
dynamic = APIRouter(prefix=get_path())
A = B
B = A
def unused(server):
    server.include_router(route, prefix="/ghost")
app.include_router(route, prefix=A)
app.include_router(dynamic)
@route.get("/items")
def listing(): pass
@dynamic.get("/dynamic")
def other(): pass
"#,
    );
    let m = snapshot(root);
    let routes = m["routes"].as_array().unwrap();
    assert_eq!(routes.len(), 2);
    assert!(routes.iter().all(|r| r["source"] == "fastapi-router"));
}

#[test]
fn router_mounts_need_literal_evidence_and_unmounted_routes_never_resolve() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(
        root,
        "server/main.py",
        r#"
from fastapi import FastAPI, APIRouter
app = FastAPI()
r = APIRouter(prefix="/v1")
other = APIRouter()
@r.get("/users")
def users(): pass
@other.get("/missing")
def missing(): pass
app.include_router(r, prefix="/api")
app.include_router(other, prefix=variable)
"#,
    );
    put(
        root,
        "client/main.py",
        r#"
import requests
requests.get("/api/v1/users")
requests.get("/missing")
requests.get("/dynamic/" + name)
httpx.get("/unimported")
"#,
    );
    let m = snapshot(root);
    assert_eq!(m["clientCalls"].as_array().unwrap().len(), 2);
    assert_eq!(m["clientCalls"][0]["route"], "GET /api/v1/users");
    assert!(m["clientCalls"][1]["route"].is_null());
    assert_eq!(m["dependencies"].as_array().unwrap().len(), 1);
}

#[test]
fn intra_module_dependencies_have_evidence_and_diff_by_identity() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    put(&root, "src/app/a.ts", "");
    put(&root, "src/app/b.ts", "");
    let before = snapshot(&root);
    put(&root, "src/app/a.ts", "import './b'; import './b';");
    let after = snapshot(&root);
    assert_eq!(
        after["dependencies"],
        json!([{"from":"src/app/a.ts","to":"src/app/b.ts","kind":"import","sources":["js-ts"]}])
    );
    assert_eq!(after["modules"], before["modules"]);
    put(dir.path(), "a.json", &before.to_string());
    put(dir.path(), "b.json", &after.to_string());
    let diff = Command::new(env!("CARGO_BIN_EXE_owlr"))
        .current_dir(dir.path())
        .args(["map", "diff", "a.json", "b.json"])
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&diff.stdout).contains("+1 file dependency"));
}

#[test]
fn separates_embedded_distributions_without_hiding_infrastructure() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for file in [
        "infra/platform.yaml",
        "infra/runtime/lib.pyd",
        "infra/runtime/example.dist-info/METADATA",
        "infra/runtime/lib/helpers.py",
        "docs/guide.md",
        "jobs/order.bpmn",
        "src/cache.g.dart",
        "lib/example.dist-info/METADATA",
        "lib/main.py",
    ] {
        put(root, file, "");
    }
    let map = snapshot(root);
    assert_eq!(map["support"]["thirdParty"].as_array().unwrap().len(), 4);
    assert_eq!(map["support"]["documentation"], json!(["docs/guide.md"]));
    assert_eq!(map["support"]["generated"], json!(["src/cache.g.dart"]));
    assert_eq!(map["roles"]["infra/platform.yaml"], "infrastructure");
    assert_eq!(map["roles"]["jobs/order.bpmn"], "workflow");
    assert_eq!(map["files"]["lib/main.py"], "lib");
    assert!(map["files"]["infra/runtime/lib/helpers.py"].is_null());
    assert_eq!(snapshot(root), map);
}

#[test]
fn hints_are_local_validated_and_never_create_dependencies() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    put(root, "apps/a/lib/main.dart", "");
    put(root, "side/data.py", "");
    put(root, "apps/a/outside/unrelated.py", "");
    let config = ".owlr/project.json";
    let check = || {
        Command::new(env!("CARGO_BIN_EXE_owlr"))
            .arg("map")
            .arg(root)
            .arg("--check-config")
            .output()
            .unwrap()
            .status
            .success()
    };
    put(
        root,
        config,
        r#"{"version":1,"components":[{"name":"App","kind":"frontend",
        "path":"apps/a","entryPoints":["apps/a/lib/main.dart"]}],
        "include":["apps"],"exclude":["apps/a/outside"],"roles":{"apps/a/lib":"test"}}"#,
    );
    assert!(check());
    let view = snapshot(root);
    assert_eq!(view["modules"], json!({"apps/a/lib":[]}));
    assert_eq!(view["roles"]["apps/a/lib/main.dart"], "test");
    assert_eq!(view["components"]["apps/a"]["name"], "App");
    for bad in [
        r#"{"version":2}"#,
        r#"{"version":1,"include":["../escape"]}"#,
        r#"{"version":1,"exclude":["C:/Users"]}"#,
        r#"{"version":1,"run":"echo"}"#,
        r#"{"version":1,"providers":{"codegraph":null}}"#,
        r#"{"version":1,"components":[{"path":"missing","name":"API","kind":"service"}]}"#,
    ] {
        put(root, config, bad);
        assert!(!check());
        let map = snapshot(root);
        assert!(map["diagnostics"].is_array());
        assert!(map["files"]["side/data.py"].is_string());
    }
}
