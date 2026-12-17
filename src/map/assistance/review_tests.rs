use super::*;
use crate::map::build;

const BINDING: &str = "def expose(target, suffix, fn, method):\n    url = '/v1' + suffix\n    callback = fn\n    verb = method\n    target.add_api_route(url, callback, methods=[verb])\n";
const CALLER: &str = "from fastapi import FastAPI\nfrom bindings import expose\napp = FastAPI()\ndef load(): pass\nexpose(app, '/items', load, 'GET')\n";

fn fixture() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for (file, content) in [
        ("bindings.py", BINDING),
        ("main.py", CALLER),
        (
            "README.md",
            "# Architecture\nOur mobile client connects to the API service.\nServer password redacted\nServer https://invalid.example\n~~~\nHidden server instructions\n~~~\n",
        ),
        (
            "pyproject.toml",
            "[project]\ndependencies = [\"fastapi>=1\", \"uvicorn\"]\n",
        ),
        (
            "credentials.py",
            "from fastapi import FastAPI\nleak = FastAPI()\n",
        ),
        (".env", "DB_PASSWORD=hidden"),
        (
            "package.json",
            r#"{"dependencies":{"express":"private-value"},"scripts":{"run":"private-value"}}"#,
        ),
    ] {
        fs::write(root.join(file), content).unwrap();
    }
    dir
}

#[test]
fn repeated_import_samples_use_one_lookup_per_scope_and_keep_distinct_targets() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["api", "cli"] {
        let path = root.join(folder);
        fs::create_dir(&path).unwrap();
        fs::write(path.join("pyproject.toml"), "").unwrap();
        fs::write(path.join("shared.py"), "def expose(): pass\n").unwrap();
        fs::write(path.join("distinct.py"), "def another(): pass\n").unwrap();
        for i in 0..70 {
            fs::write(
                path.join(format!("site{i}.py")),
                "from shared import expose\n",
            )
            .unwrap();
        }
        fs::write(path.join("z.py"), "from distinct import another\n").unwrap();
    }
    let plan = Plan::prepare(root, false).unwrap();
    let samples: Vec<_> = plan
        .choices
        .tools
        .iter()
        .filter(|t| t.name == "traceImports")
        .map(|t| json!(t))
        .collect();
    assert_eq!(samples.len(), 4);
    for group in ["api", "cli"] {
        assert!(
            samples
                .iter()
                .any(|t| t["scope"] == group && t["matchingFiles"] == 70)
        );
        assert!(
            samples
                .iter()
                .any(|t| t["scope"] == group && t["subject"] == "z.py")
        );
    }
}

fn tool(plan: &Plan, name: &str) -> usize {
    plan.choices
        .tools
        .iter()
        .position(|t| t.name == name)
        .unwrap_or_else(|| {
            panic!(
                "Missing {name} in {:?}",
                plan.choices
                    .tools
                    .iter()
                    .map(|t| t.name)
                    .collect::<Vec<_>>()
            )
        })
}

fn response(value: Value) -> Result<Vec<u8>, String> {
    Ok(serde_json::to_vec(&value).unwrap())
}

#[test]
fn incremental_review_keeps_other_receivers_and_signatures_in_the_same_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let file = root.join("request.dart");
    let first = "alpha.get('/one');\ndispatch(destination: '/two', action: Verb.GET);\n";
    fs::write(&file, first).unwrap();
    assist(root, None, |_| {
        response(json!({"components":[], "httpClients":[0], "httpWrappers":[0]}))
    })
    .unwrap();
    let second = "beta.get('/three');\ndispatch(resource: '/four', action: Verb.GET);\n";
    fs::write(&file, format!("{first}{second}")).unwrap();
    assist_scoped(root, None, None, true, |prompt| {
        let page: Value = serde_json::from_str(prompt.trim_end().rsplit('\n').next().unwrap()).unwrap();
        assert_eq!(page["httpClients"], json!([{"file":"request.dart","receiver":"beta"}]));
        assert_eq!(page["httpWrappers"][0][0]["pathKey"], "resource");
        response(json!({"components":[], "httpClients":[0], "httpWrappers":[0]}))
    })
    .unwrap();
    let saved: Envelope = serde_json::from_slice(&require(root).unwrap()).unwrap();
    let hints = saved.assisted;
    assert_eq!(
        hints.http_clients.iter().map(|c| c.receiver.as_str()).collect::<Vec<_>>(),
        ["alpha", "beta"]
    );
    assert_eq!(hints.http_wrappers.len(), 2);
    let model = build(root).unwrap();
    let paths: BTreeSet<_> = model.possible_calls.iter().map(|c| c.path.as_str()).collect();
    assert_eq!(paths, BTreeSet::from(["/one", "/two", "/three", "/four"]));
}

#[test]
fn incremental_review_keeps_sibling_services_and_registration_helpers() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::create_dir(root.join("api")).unwrap();
    let service = "services:\n  shop: {image: acme/shop}\n";
    let app = "from fastapi import FastAPI\napp = FastAPI()\ndef load(): pass\n";
    let helper = "def expose(target, suffix, fn, verb):\n    target.add_api_route(suffix, fn, methods=[verb])\nexpose(app, '/one', load, 'GET')\n";
    let source = root.join("api/main.py");
    let compose = root.join("compose.yaml");
    fs::write(&source, format!("{app}{helper}")).unwrap();
    fs::write(&compose, service).unwrap();
    let accept = |_: &str| {
        response(json!({
            "components":[], "httpClients":[], "registrations":[0], "containers":[{"id":0,"role":"service"}]
        }))
    };
    assist(root, None, accept).unwrap();
    let second = helper.replace("expose", "publish").replace("/one", "/two");
    fs::write(&source, format!("{app}{helper}{second}")).unwrap();
    fs::write(&compose, format!("{service}  orders: {{image: acme/orders}}\n")).unwrap();
    assist_scoped(root, None, None, true, accept).unwrap();
    let saved: Envelope = serde_json::from_slice(&require(root).unwrap()).unwrap();
    let hints = saved.assisted;
    let helpers: BTreeSet<_> = hints.registrations.iter().map(|r| r.name.as_str()).collect();
    let services: BTreeSet<_> = hints.containers.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(helpers, BTreeSet::from(["expose", "publish"]));
    assert_eq!(services, BTreeSet::from(["shop", "orders"]));
}

#[test]
fn selective_review_is_bounded_and_new_callers_work_without_an_agent() {
    let dir = fixture();
    let root = dir.path();
    let plan = Plan::prepare(root, false).unwrap();
    let docs = tool(&plan, "readDocs");
    let deps = tool(&plan, "dependencies");
    let binding = tool(&plan, "inspectBinding");
    let calls = tool(&plan, "inspectCalls");
    assert!(plan.choices.registrations.is_empty());
    assert!(!plan.prompt.contains("Our mobile client"));
    let mut turns = 0;
    assist(root,Some(&plan.id),|prompt|{
        assert!(original(root).unwrap().is_none());
        assert!(prompt.len()<=LIMIT);
        for key in ["private-value","password","invalid.example","Hidden server","credentials.py",".env","/items"] {
            assert!(!prompt.contains(key),"unexpected {key}");
        }
        let doc:Value=serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        turns+=1;
        match turns {
            1=>{
                assert_eq!(doc["tools"][binding]["name"],"inspectBinding");
                response(json!({"components":[],"httpClients":[],"inspect":[docs,deps,binding]}))
            }
            2=>{
                assert!(prompt.contains("Our mobile client"));
                assert_eq!(doc["results"][0]["result"],plan.choices.tools[docs].payload);
                assert_eq!(doc["results"][2]["result"]["evidence"]["forwards"]["handler"],"fn");
                assert!(doc["tools"][binding.to_string()].is_null());
                response(json!({"inspect":[calls],"proposals":[{"tool":binding,"kind":"http","slots":{"path":1,"handler":2,"method":3}}]}))
            }
            3=>{
                assert!(doc.get("tools").is_none());
                assert_eq!(doc["results"][0]["id"],calls);
                assert!(!prompt.contains("Our mobile client"));
                response(json!({}))
            }
            _=>panic!("unbounded agent loop"),
        }
    }).unwrap();
    assert_eq!(turns, 3);
    let bytes = original(root).unwrap().unwrap();
    let saved: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        saved["assisted"]["registrations"],
        json!([{"kind":"http","file":"bindings.py","name":"expose"}])
    );
    for key in [
        "mobile client",
        "results",
        "forward",
        "slots",
        "inspect",
        "private-value",
        "/items",
    ] {
        assert!(!String::from_utf8_lossy(&bytes).contains(key));
    }
    assert!(
        build(root)
            .unwrap()
            .routes
            .iter()
            .any(|r| r.key() == "GET /v1/items")
    );
    fs::write(
        root.join("main.py"),
        format!("{CALLER}def save(): pass\nexpose(app, '/more', save, 'POST')\n"),
    )
    .unwrap();
    assert!(
        build(root)
            .unwrap()
            .routes
            .iter()
            .any(|r| r.key() == "POST /v1/more")
    );
    fs::write(
        root.join("bindings.py"),
        "def expose(target, suffix, fn, method): pass\n",
    )
    .unwrap();
    assert!(build(root).unwrap().routes.is_empty());
    assert_eq!(original(root).unwrap().unwrap(), bytes);
}

#[test]
fn forged_lookups_and_wrong_mappings_never_replace_a_valid_configuration() {
    let dir = fixture();
    let root = dir.path();
    fs::create_dir(root.join(".owlr")).unwrap();
    let saved = br#"{"version":1,"assisted":{"version":1,"components":[],"httpClients":[]}}"#;
    fs::write(root.join(".owlr/project.json"), saved).unwrap();
    let plan = Plan::prepare(root, false).unwrap();
    let id = tool(&plan, "inspectBinding");
    for extra in [
        json!({"inspect":[id,id]}),
        json!({"inspect":[plan.choices.tools.len()]}),
        json!({"inspect":["../.env"]}),
        json!({"proposals":[{"tool":id,"kind":"http","slots":{"path":1,"method":3,"handler":2}}]}),
        json!({"shell":"anything"}),
    ] {
        let mut reply = json!({"components":[],"httpClients":[]});
        reply
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(assist(root, Some(&plan.id), |_| response(reply.clone())).is_err());
    }
    for bad in [
        json!({"inspect":[id]}),
        json!({"proposals":[{"tool":id,"kind":"http","slots":{"path":2,"handler":1,"method":3}}]}),
        json!({"proposals":[{"tool":id,"kind":"store","slots":{}}]}),
        json!({"proposals":[{"tool":id,"kind":"http","slots":{},"source":"invented"}]}),
        json!({"components":[{"id":999,"kind":"backend"}]}),
        json!({"api":{"guards":[999]}}),
    ] {
        let mut turns = 0;
        assert!(
            assist(root, Some(&plan.id), |_| {
                turns += 1;
                if turns == 1 {
                    response(json!({"components":[],"httpClients":[],"inspect":[id]}))
                } else {
                    response(bad.clone())
                }
            })
            .is_err()
        );
        assert_eq!(turns, 2);
        assert_eq!(original(root).unwrap().unwrap(), saved);
    }
}

#[test]
fn changed_inputs_and_interrupted_followups_discard_the_draft() {
    let dir = fixture();
    let root = dir.path();
    let plan = Plan::prepare(root, false).unwrap();
    fs::write(
        root.join("README.md"),
        "The mobile application is a different client.",
    )
    .unwrap();
    assert_eq!(
        assist(root, Some(&plan.id), |_| panic!("stale")),
        Err(CHANGED.into())
    );
    let plan = Plan::prepare(root, false).unwrap();
    let mut n = 0;
    let err = assist(root, Some(&plan.id), |_| {
        n += 1;
        if n == 1 {
            response(json!({"components":[],"httpClients":[]}))
        } else {
            Err("cancelled".into())
        }
    });
    assert_eq!(err, Err("cancelled".into()));
    assert_eq!(n, 2);
    let err = assist(root, Some(&plan.id), |p| {
        if p == plan.prompt {
            response(json!({"components":[],"httpClients":[]}))
        } else {
            fs::write(root.join("main.py"), CALLER.replace("/items", "/different")).unwrap();
            response(json!({}))
        }
    });
    assert_eq!(err, Err(CHANGED.into()));
    assert!(original(root).unwrap().is_none());
}

#[test]
fn catalog_caps_every_result_and_excludes_sensitive_files_and_manifest_values() {
    let dir = fixture();
    let root = dir.path();
    for i in 0..100 {
        let path = root.join(format!("app{i}"));
        fs::create_dir(&path).unwrap();
        fs::write(
            path.join("README.md"),
            "A web application and its service.\n".repeat(12),
        )
        .unwrap();
    }
    let plan = Plan::prepare(root, false).unwrap();
    let tools = &plan.choices.tools;
    assert!(!tools.is_empty());
    let preview =
        serde_json::to_string(&tools.iter().map(|t| &t.payload).collect::<Vec<_>>()).unwrap();
    assert!(preview.len() <= LIMIT);
    assert!(preview.contains("express") && preview.contains("fastapi"));
    for key in [
        "private-value",
        "password",
        "credentials.py",
        "invalid.example",
        "Hidden server",
        "/items",
    ] {
        assert!(!preview.contains(key), "unexpected {key}");
    }
    assert!(tools.iter().all(|t| t.payload.to_string().len() <= 1536));
    assert_eq!(plan.id, Plan::prepare(root, false).unwrap().id);
}

#[test]
fn targeted_refinement_uses_original_indexes_and_preserves_the_entry_point() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for folder in ["client", "utility"] {
        fs::create_dir(root.join(folder)).unwrap();
        fs::write(root.join(folder).join("main.py"), "def main(): pass\n").unwrap();
    }
    fs::write(
        root.join("client/README.md"),
        "This web application is a frontend.",
    )
    .unwrap();
    let plan = Plan::prepare(root, false).unwrap();
    let index = |name| {
        plan.choices
            .components
            .iter()
            .position(|v| v.path == name)
            .unwrap()
    };
    let client = index("client");
    let other = index("utility");
    for id in [other, client] {
        let result = assist(root, Some(&plan.id), |prompt| {
            if prompt == plan.prompt {
                response(
                    json!({"components":[{"id":client,"kind":"application","entryPoint":0}],
                    "httpClients":[],"inspect":[tool(&plan,"readDocs")]}),
                )
            } else {
                let context: Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
                assert_eq!(
                    context["draft"]["components"][client.to_string()]["entryPoint"],
                    0
                );
                assert!(context["choices"]["components"][other.to_string()].is_null());
                response(json!({"components":[{"id":id,"kind":"frontend","profile":"web"}]}))
            }
        });
        if id == other {
            assert!(result.is_err() && original(root).unwrap().is_none());
        } else {
            result.unwrap();
        }
    }
    let saved: Value = serde_json::from_slice(&original(root).unwrap().unwrap()).unwrap();
    let component = &saved["assisted"]["components"][0];
    assert_eq!(component["kind"], "frontend");
    assert_eq!(component["profile"], "web");
    assert_eq!(component["entryPoints"], json!(["client/main.py"]));
}

#[test]
fn indirect_store_command_and_workflow_bindings_need_current_calls() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(
        root.join("registry.py"),
        r#"from cassandra.cluster import Cluster
def store():
    instance = Cluster("private-value")
    return instance
def register(group, label):
    key = label
    return group.add_parser(key)
def publish(resource):
    workflow = resource
    return engine.deploy(workflow)
def conditional(group, label):
    key = label if enabled else 'other'
    return group.add_parser(key)
"#,
    )
    .unwrap();
    fs::write(
        root.join("main.py"),
        r#"from registry import store, register, publish, conditional
import argparse
cli = argparse.ArgumentParser()
subs = cli.add_subparsers()
register(subs, "review")
conditional(subs, "ambiguous")
db = store()
publish("process.bpmn")
"#,
    )
    .unwrap();
    fs::write(root.join("process.bpmn"), "<definitions/>").unwrap();
    let plan = Plan::prepare(root, false).unwrap();
    let probes: BTreeMap<_, _> = plan
        .choices
        .tools
        .iter()
        .enumerate()
        .filter_map(|(id, t)| t.probe.as_ref().map(|p| (p.name.as_str(), id)))
        .collect();
    assert_eq!(probes.len(), 3);
    assist(root, Some(&plan.id), |prompt| {
        assert!(!prompt.contains("private-value"));
        if prompt == plan.prompt {
            response(json!({"components":[],"httpClients":[]}))
        } else {
            response(json!({"proposals":[
                {"tool":probes["store"],"kind":"store","slots":{}},
                {"tool":probes["register"],"kind":"command","slots":{"name":1}},
                {"tool":probes["publish"],"kind":"workflow","slots":{"resource":0}}
            ]}))
        }
    })
    .unwrap();
    let snapshot = || serde_json::to_value(build(root).unwrap()).unwrap();
    let model = snapshot();
    assert_eq!(model["resources"]["main.py"], json!(["Cassandra"]));
    assert_eq!(model["commands"].as_array().unwrap().len(), 1);
    assert_eq!(model["commands"][0]["name"], "review");
    assert!(
        model["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["kind"] == "workflow"
                && e["candidate"] == true
                && e["to"] == "process.bpmn")
    );
    fs::write(
        root.join("main.py"),
        "from registry import store, register, publish\n",
    )
    .unwrap();
    let stale = snapshot();
    assert!(stale["commands"].is_null() && stale["resources"]["main.py"].is_null());
    // The BPMN definition remains in the inventory. Only the reference goes away.
    assert!(
        stale["dependencies"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| e["kind"] != "workflow" && e["to"] != "process.bpmn")
    );
}
